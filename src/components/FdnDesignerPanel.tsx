import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Grid3x3,
  Play,
  Square,
  Download,
  Camera,
  GitCompare,
  PlusCircle,
  Activity,
  Cpu,
  AlertTriangle,
  CheckCircle2,
  BookmarkPlus,
  RotateCcw,
  Sparkles,
  Scale,
  Waves,
  Sliders,
} from 'lucide-react';
import { AbsorptionCalibrationTab } from './AbsorptionCalibrationTab';
import { ModulationDesignerTab } from './ModulationDesignerTab';
import { useStore } from '../store';
import {
  evaluateFdnCandidate,
  exportFdnCandidatesToCsv,
  FdnCandidateEvaluation,
  FdnDesignerSpec,
  FdnEqualMemoryComparisonReport,
  FdnParameterSweepResult,
  generateFdnCandidateVisualGraph,
} from '../dsp/fdn/designer/fdnDesigner';
import {
  normalizeMatrixBySingularValue,
  projectMatrixToOrthogonal,
} from '../dsp/fdn/matrix/feedbackMatrices';
import { orthonormalizeInjectionMatrix } from '../dsp/fdn/injection/injectionMatrix';
import { orthonormalizeExtractionMatrix } from '../dsp/fdn/extraction/extractionMatrix';
import {
  ExtractionFamily,
  FdnDimension,
  FeedbackMatrixFamily,
  InjectionExtractionCoupling,
  InjectionFamily,
  RectangularMatrixData,
  SparseOrthogonalMode,
} from '../dsp/fdn/matrix/types';
import { DelayDistributionStrategy } from '../dsp/diffusion/delayDistribution';
import { createAnalysisSnapshot, runAcousticAnalysis } from '../dsp/analysis';
import { createCausalExecutor } from '../dsp/executor';
import { compileVisualGraph } from '../dsp/compiler';
import { LabExperimentWorkerClient } from '../workers/labExperimentClient';
import { MacroDef } from '../utils/macroUtils';

type FdnTab = 'designer' | 'absorption' | 'modulation' | 'matrix' | 'energy' | 'experiments';

const DEFAULT_FDN_SPEC: FdnDesignerSpec = {
  id: 'fdn_designer_candidate',
  label: 'True Stereo FDN-4 Hadamard',
  sampleRate: 48000,
  memoryProfile: 'compact',
  dimension: 4,
  matrixFamily: 'hadamard',
  sparseMode: 'permutationRotation',
  injectionFamily: 'dualColumnOrthogonal',
  extractionFamily: 'orthogonal',
  coupling: 'independent',
  delayStrategy: 'primeOriented',
  minDelayMs: 11.3,
  maxDelayMs: 37.9,
  feedbackGain: 0.84,
  damping: 0.18,
  dryMix: 0,
  wetMix: 1,
  freeze: false,
  seed: 1337,
  customMatrixA: null,
  customMatrixB: null,
  customMatrixC: null,
  customMatrixD: null,
  inputDiffuser: {
    enabled: false,
    stages: 3,
    minDelayMs: 2.3,
    maxDelayMs: 10.7,
    gain: 0.62,
    stereoSpread: 0.35,
  },
  outputDiffuser: {
    enabled: false,
    stages: 2,
    minDelayMs: 1.9,
    maxDelayMs: 6.7,
    gain: 0.58,
    stereoSpread: 0.4,
  },
};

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

function fmtNum(v: number | null | undefined, digits = 3, unit = ''): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return 'N/A';
  return `${v.toFixed(digits)}${unit}`;
}

/** Diverging red / neutral / blue cell color mapper for matrix heatmaps */
function getDivergingCellStyle(val: number, maxAbs: number): React.CSSProperties {
  const norm = maxAbs > 1e-9 ? Math.max(-1, Math.min(1, val / maxAbs)) : 0;
  const alpha = Math.min(0.82, Math.abs(norm) * 0.78);
  if (Math.abs(norm) < 0.015) {
    return { backgroundColor: 'rgba(15, 23, 42, 0.9)', color: '#94a3b8' };
  }
  if (norm > 0) {
    return {
      backgroundColor: `rgba(225, 29, 72, ${alpha.toFixed(3)})`,
      color: alpha > 0.35 ? '#fff1f2' : '#fecdd3',
    };
  }
  return {
    backgroundColor: `rgba(37, 99, 235, ${alpha.toFixed(3)})`,
    color: alpha > 0.35 ? '#eff6ff' : '#bfdbfe',
  };
}

interface MatrixHeatmapProps {
  title: string;
  subtitle: string;
  matrix: RectangularMatrixData;
  editable: boolean;
  testIdPrefix: string;
  onChangeCell: (row: number, col: number, nextValue: number) => void;
}

function MatrixHeatmap({
  title,
  subtitle,
  matrix,
  editable,
  testIdPrefix,
  onChangeCell,
}: MatrixHeatmapProps) {
  let maxAbs = 0;
  for (let i = 0; i < matrix.values.length; i++) {
    const a = Math.abs(matrix.values[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs < 1e-6) maxAbs = 1;

  return (
    <div
      data-testid={`${testIdPrefix}-heatmap`}
      className="bg-slate-900/90 border border-slate-800 rounded-sm p-3"
    >
      <div className="flex items-center justify-between mb-2">
        <div>
          <div className="text-xs font-mono font-semibold text-slate-200 uppercase tracking-wider">
            {title} ({matrix.rows}×{matrix.cols})
          </div>
          <div className="text-[11px] text-slate-400">{subtitle}</div>
        </div>
        <div className="flex items-center gap-2 text-[10px] font-mono text-slate-400">
          <span className="inline-block w-2.5 h-2.5 bg-blue-600/80 border border-blue-400/40" />
          <span>-</span>
          <span className="inline-block w-2.5 h-2.5 bg-slate-900 border border-slate-700" />
          <span>0</span>
          <span className="inline-block w-2.5 h-2.5 bg-rose-600/80 border border-rose-400/40" />
          <span>+</span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <div
          className="grid gap-1"
          style={{ gridTemplateColumns: `repeat(${matrix.cols}, minmax(${matrix.cols >= 8 ? '54px' : '64px'}, 1fr))` }}
        >
          {Array.from({ length: matrix.rows }).map((_, r) =>
            Array.from({ length: matrix.cols }).map((__, c) => {
              const v = matrix.values[r * matrix.cols + c] ?? 0;
              const style = getDivergingCellStyle(v, maxAbs);
              return (
                <div
                  key={`${r}_${c}`}
                  style={style}
                  className="border border-slate-800/80 rounded-sm px-1 py-1 text-center font-mono text-[11px] tabular-nums"
                >
                  {editable ? (
                    <input
                      data-testid={`${testIdPrefix}-cell-${r}-${c}`}
                      type="number"
                      step="0.05"
                      value={Number(v.toFixed(4))}
                      onChange={(e) => {
                        const parsed = parseFloat(e.target.value);
                        if (Number.isFinite(parsed)) {
                          onChangeCell(r, c, parsed);
                        }
                      }}
                      className="w-full bg-transparent text-center font-mono text-[11px] tabular-nums outline-none focus:bg-slate-950/70 rounded-sm"
                    />
                  ) : (
                    <span>{v.toFixed(3)}</span>
                  )}
                </div>
              );
            }),
          )}
        </div>
      </div>
    </div>
  );
}

export function FdnDesignerPanel() {
  const isOpen = useStore((s) => s.isFdnDesignerOpen);
  const setOpen = useStore((s) => s.setFdnDesignerOpen);
  const setAnalysisOpen = useStore((s) => s.setAnalysisOpen);
  const addAnalysisSnapshot = useStore((s) => s.addAnalysisSnapshot);
  const insertDiffusionSubgraph = useStore((s) => s.insertDiffusionSubgraph);
  const setMacros = useStore((s) => s.setMacros);
  const macros = useStore((s) => s.macros);

  const [activeTab, setActiveTab] = useState<FdnTab>('designer');
  const [spec, setSpec] = useState<FdnDesignerSpec>(DEFAULT_FDN_SPEC);
  const [candidate, setCandidate] = useState<FdnCandidateEvaluation | null>(null);
  const [editMatrices, setEditMatrices] = useState<boolean>(false);

  // Off-main-thread Worker state
  const workerClientRef = useRef<LabExperimentWorkerClient | null>(null);
  const [eqReport, setEqReport] = useState<FdnEqualMemoryComparisonReport | null>(null);
  const [selectedBudgetKiB, setSelectedBudgetKiB] = useState<number>(32);
  const [eqRunning, setEqRunning] = useState(false);
  const [eqProgress, setEqProgress] = useState<{ done: number; total: number; label?: string }>({ done: 0, total: 0 });
  const [sweepRunning, setSweepRunning] = useState(false);
  const [sweepProgress, setSweepProgress] = useState<{ done: number; total: number; label?: string }>({ done: 0, total: 0 });
  const [sweepResult, setSweepResult] = useState<FdnParameterSweepResult | null>(null);
  const [sweepMaxPoints, setSweepMaxPoints] = useState<number>(12);
  const [lastExecutedInWorker, setLastExecutedInWorker] = useState<boolean | null>(null);

  // Audition playback
  const [isAuditioning, setIsAuditioning] = useState(false);
  const auditionCtxRef = useRef<AudioContext | null>(null);
  const auditionSrcRef = useRef<AudioBufferSourceNode | null>(null);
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
      const ev = evaluateFdnCandidate(spec, { irDurationSec: 1.0 });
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
      // already stopped
    }
    auditionSrcRef.current = null;
    setIsAuditioning(false);
  };

  const evaluateAndSet = (nextSpec: FdnDesignerSpec, message?: string) => {
    const ev = evaluateFdnCandidate(nextSpec, { irDurationSec: 1.0 });
    setCandidate(ev);
    setNotice({
      kind: ev.compiledOk ? 'ok' : 'err',
      text:
        message ??
        (ev.compiledOk
          ? `Evaluated "${ev.label}" (${fmtBytes(ev.monoFdnDelayBytes)} mono delay RAM, ${fmtBytes(ev.monoSavingsBytes)} saved vs stereo-duplicated).`
          : `Failed causal compilation: ${ev.infeasibleReason}`),
    });
  };

  const updateSpec = (patch: Partial<FdnDesignerSpec>, clearCustomMatrices = false) => {
    setSpec((prev) => {
      const next: FdnDesignerSpec = {
        ...prev,
        ...patch,
        ...(clearCustomMatrices
          ? { customMatrixA: null, customMatrixB: null, customMatrixC: null, customMatrixD: null }
          : {}),
      };
      return next;
    });
  };

  const handleAudition = async () => {
    if (isAuditioning) {
      stopAudition();
      return;
    }
    const targetSpec = candidate?.spec ?? spec;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        setNotice({ kind: 'warn', text: 'Web Audio API unavailable in this environment.' });
        return;
      }
      const { nodes, edges } = generateFdnCandidateVisualGraph(targetSpec, { includeLimiter: true });
      const compiled = compileVisualGraph(nodes, edges, {}, {
        sampleRate: targetSpec.sampleRate,
        memoryProfile: targetSpec.memoryProfile ?? 'compact',
        temporalSemantics: 'causal_topological_v1',
      });
      if (!compiled.ok || !compiled.ir) {
        setNotice({ kind: 'err', text: 'Candidate could not be compiled for audition.' });
        return;
      }
      const exec = createCausalExecutor();
      exec.prepare(compiled.ir, { enableParamSmoothing: false });
      const len = Math.round(targetSpec.sampleRate * 1.5);
      const inL = new Float32Array(len);
      const inR = new Float32Array(len);
      inL[0] = 0.85;
      inR[0] = 0.85;
      const outL = new Float32Array(len);
      const outR = new Float32Array(len);
      exec.processBlock(inL, inR, outL, outR, len);
      exec.dispose();

      if (!auditionCtxRef.current) {
        auditionCtxRef.current = new AudioCtx({ sampleRate: targetSpec.sampleRate });
      }
      const ctx = auditionCtxRef.current;
      if (ctx.state === 'suspended') await ctx.resume();
      const buf = ctx.createBuffer(2, len, targetSpec.sampleRate);
      let pk = 0;
      for (let i = 0; i < len; i++) {
        pk = Math.max(pk, Math.abs(outL[i]), Math.abs(outR[i]));
      }
      const scale = pk > 1e-6 ? 0.7 / pk : 1.0;
      const ch0 = buf.getChannelData(0);
      const ch1 = buf.getChannelData(1);
      for (let i = 0; i < len; i++) {
        ch0[i] = outL[i] * scale;
        ch1[i] = outR[i] * scale;
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.onended = () => setIsAuditioning(false);
      auditionSrcRef.current = src;
      setIsAuditioning(true);
      src.start();
      setNotice({ kind: 'ok', text: `Auditioning true-stereo impulse response for "${targetSpec.label}".` });
    } catch (err: any) {
      setIsAuditioning(false);
      setNotice({ kind: 'err', text: err?.message || 'Audition playback failed.' });
    }
  };

  const handleSaveSnapshot = (openAnalysis = false) => {
    const target = candidate;
    if (!target || !target.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate first.' });
      return;
    }
    try {
      const vg = generateFdnCandidateVisualGraph(target.spec, { includeLimiter: false });
      const res = runAcousticAnalysis(
        { nodes: vg.nodes, edges: vg.edges, macros: {} },
        {
          sampleRate: target.spec.sampleRate,
          durationSec: 1.5,
          blockSize: 128,
          channelMode: 'dual-mono',
          limiterMode: 'off',
          memoryProfile: target.spec.memoryProfile ?? 'compact',
          temporalSemantics: 'causal_topological_v1',
          excitation: { kind: 'unitImpulse', amplitude: 1.0 },
          computeOctaveBands: true,
          computeEchoDensity: true,
          computeSpectral: true,
        },
      );
      const snap = createAnalysisSnapshot(res, `FDNLab: ${target.label}`, { kind: 'reproducible' });
      addAnalysisSnapshot(snap);
      if (openAnalysis) {
        setOpen(false);
        setAnalysisOpen(true);
      } else {
        setNotice({ kind: 'ok', text: `Saved reproducible causal snapshot "${snap.name}" to Acoustic Lab.` });
      }
    } catch (err: any) {
      setNotice({ kind: 'err', text: err?.message || 'Failed to save snapshot.' });
    }
  };

  const handleInsertIntoGraph = () => {
    const target = candidate;
    if (!target || !target.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate first.' });
      return;
    }
    const vg = generateFdnCandidateVisualGraph(target.spec, { includeLimiter: true });
    // Filter out audioIn/audioOut so we insert the clean processing subgraph cleanly
    const subNodes = vg.nodes.filter((n) => n.type !== 'audioIn' && n.type !== 'audioOut');
    const subNodeIds = new Set(subNodes.map((n) => n.id));
    const subEdges = vg.edges.filter((e) => subNodeIds.has(e.source) && subNodeIds.has(e.target));
    insertDiffusionSubgraph(subNodes as any, subEdges as any, true);
    setNotice({
      kind: 'ok',
      text: `Inserted "${target.label}" into the main graph (undoable) and activated Causal v1 engine.`,
    });
  };

  const handleSaveAsMacro = () => {
    const target = candidate;
    if (!target || !target.compiledOk) {
      setNotice({ kind: 'warn', text: 'Generate a valid candidate first.' });
      return;
    }
    const vg = generateFdnCandidateVisualGraph(target.spec, { includeLimiter: false });
    const subNodes = vg.nodes.filter((n) => n.type !== 'audioIn' && n.type !== 'audioOut');
    const subNodeIds = new Set(subNodes.map((n) => n.id));
    const subEdges = vg.edges.filter((e) => subNodeIds.has(e.source) && subNodeIds.has(e.target));
    const macroId = `fdn_macro_${Date.now()}`;
    const firstId = subNodes[0]?.id ?? 'n_sfdn';
    const lastId = subNodes[subNodes.length - 1]?.id ?? 'n_sfdn';
    const def: MacroDef = {
      id: macroId,
      name: target.label || `Stereo FDN-${target.spec.dimension}`,
      nodes: subNodes as any,
      edges: subEdges as any,
      inPorts: [{ id: 'in-1', internalNodeId: firstId, internalHandle: 'in-1' }],
      outPorts: [{ id: 'out-1', internalNodeId: lastId, internalHandle: 'out-1' }],
    };
    setMacros({ ...macros, [macroId]: def });
    try {
      const existing = JSON.parse(localStorage.getItem('reverb_user_macros') || '[]');
      existing.push(def);
      localStorage.setItem('reverb_user_macros', JSON.stringify(existing));
    } catch {
      // ignore localStorage errors in private mode
    }
    setNotice({ kind: 'ok', text: `Saved "${def.name}" to Custom Macros library.` });
  };

  // Explicit user-triggered matrix actions (NEVER silent!)
  const handleCellEdit = (which: 'A' | 'B' | 'C', row: number, col: number, value: number) => {
    if (!candidate) return;
    const base =
      which === 'A'
        ? (spec.customMatrixA ?? candidate.layout.matrixA)
        : which === 'B'
          ? (spec.customMatrixB ?? candidate.layout.matrixB)
          : (spec.customMatrixC ?? candidate.layout.matrixC);
    const nextValues = [...base.values];
    nextValues[row * base.cols + col] = value;
    const updated: RectangularMatrixData = { rows: base.rows, cols: base.cols, values: nextValues };
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      ...(which === 'A' ? { matrixFamily: 'custom', customMatrixA: updated } : {}),
      ...(which === 'B' ? { injectionFamily: 'custom', customMatrixB: updated } : {}),
      ...(which === 'C' ? { extractionFamily: 'custom', customMatrixC: updated } : {}),
    };
    setSpec(nextSpec);
    evaluateAndSet(nextSpec, `Updated custom matrix ${which}[${row},${col}] = ${value} (preserved verbatim, no silent normalization).`);
  };

  const handleNormalizeMatrixA = () => {
    if (!candidate) return;
    const currentA = spec.customMatrixA ?? candidate.layout.matrixA;
    const sigmaBefore = candidate.matrixADiagnostics.largestSingularValueEstimate;
    const normalized = normalizeMatrixBySingularValue(currentA);
    const scaleApplied = sigmaBefore > 1e-12 ? 1 / sigmaBefore : 1;
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      matrixFamily: 'custom',
      customMatrixA: normalized,
    };
    setSpec(nextSpec);
    evaluateAndSet(
      nextSpec,
      `Normalized Matrix A explicitly by 1/σ_max (scale=${scaleApplied.toFixed(4)}).`,
    );
  };

  const handleProjectMatrixA = () => {
    if (!candidate) return;
    const currentA = spec.customMatrixA ?? candidate.layout.matrixA;
    const { matrix: projected, method, orthogonalityErrorFrob } = projectMatrixToOrthogonal(currentA);
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      matrixFamily: 'custom',
      customMatrixA: projected,
    };
    setSpec(nextSpec);
    evaluateAndSet(
      nextSpec,
      `Projected Matrix A to nearest orthogonal matrix via ${method} (||A^T A - I||_F = ${orthogonalityErrorFrob.toExponential(2)}).`,
    );
  };

  const handleOrthonormalizeBC = () => {
    if (!candidate) return;
    const curB = spec.customMatrixB ?? candidate.layout.matrixB;
    const curC = spec.customMatrixC ?? candidate.layout.matrixC;
    const nextB = orthonormalizeInjectionMatrix(curB);
    const nextC = orthonormalizeExtractionMatrix(curC);
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      injectionFamily: 'custom',
      extractionFamily: 'custom',
      customMatrixB: nextB,
      customMatrixC: nextC,
    };
    setSpec(nextSpec);
    evaluateAndSet(nextSpec, 'Explicitly orthonormalized B columns and C rows.');
  };

  const handleRestoreFamilyMatrices = () => {
    const nextSpec: FdnDesignerSpec = {
      ...spec,
      matrixFamily: spec.matrixFamily === 'custom' ? 'hadamard' : spec.matrixFamily,
      injectionFamily: spec.injectionFamily === 'custom' ? 'dualColumnOrthogonal' : spec.injectionFamily,
      extractionFamily: spec.extractionFamily === 'custom' ? 'orthogonal' : spec.extractionFamily,
      customMatrixA: null,
      customMatrixB: null,
      customMatrixC: null,
      customMatrixD: null,
    };
    setSpec(nextSpec);
    evaluateAndSet(nextSpec, 'Restored parametric A, B, C family matrices.');
  };

  // Worker-backed Equal-Memory & Sweep handlers
  const handleRunEqualMemory = async () => {
    const client = workerClientRef.current;
    if (!client) return;
    setEqRunning(true);
    setEqProgress({ done: 0, total: 5, label: 'Launching Web Worker...' });
    try {
      const { report, meta } = await client.runFdnEqualMemory([16, 32, 64, 128, 256], spec.sampleRate, (p) => {
        setEqProgress({ done: p.completed, total: p.total, label: p.label });
      });
      setEqReport(report);
      setLastExecutedInWorker(meta.executedInWorker);
      setNotice({
        kind: 'ok',
        text: `Equal-Memory FDN comparison completed (${report.entries.length} entries across 16-256 KiB; ${meta.executedInWorker ? 'Web Worker' : 'fallback'}).`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        setNotice({ kind: 'warn', text: 'Equal-Memory FDN run cancelled immediately.' });
      } else {
        setNotice({ kind: 'err', text: err?.message || 'Equal-Memory FDN run failed.' });
      }
    } finally {
      setEqRunning(false);
    }
  };

  const handleRunSweep = async () => {
    const client = workerClientRef.current;
    if (!client) return;
    setSweepRunning(true);
    setSweepProgress({ done: 0, total: sweepMaxPoints, label: 'Launching FDN sweep worker...' });
    try {
      const { result, meta } = await client.runFdnSweep(
        {
          sampleRate: spec.sampleRate,
          memoryProfile: spec.memoryProfile ?? 'compact',
          dimensions: [4, 8],
          matrixFamilies: ['hadamard', 'householder', 'givens', 'sparseOrthogonal'],
          injectionFamilies: ['dualColumnOrthogonal', 'hadamardColumns'],
          extractionFamilies: ['orthogonal', 'alternatingSigns'],
          couplings: ['independent', 'sharedBasis'],
          delayStrategy: spec.delayStrategy,
          minDelayMs: spec.minDelayMs,
          maxDelayMs: spec.maxDelayMs,
          feedbackGain: spec.feedbackGain,
          damping: spec.damping,
          seed: spec.seed,
          irDurationSec: 0.85,
          maxPoints: sweepMaxPoints,
        },
        (p) => setSweepProgress({ done: p.completed, total: p.total, label: p.label }),
      );
      setSweepResult(result);
      setLastExecutedInWorker(meta.executedInWorker);
      setNotice({
        kind: result.cancelled ? 'warn' : 'ok',
        text: `FDN Sweep finished: ${result.completedCount}/${result.totalPlanned} candidates, ${result.pareto.paretoFront.length} Pareto-optimal (${result.elapsedMs} ms, ${meta.executedInWorker ? 'Web Worker' : 'fallback'}).`,
      });
    } catch (err: any) {
      if (err?.message === 'WORKER_REQUEST_CANCELLED') {
        setNotice({ kind: 'warn', text: 'FDN parameter sweep cancelled immediately (worker terminated).' });
      } else {
        setNotice({ kind: 'err', text: err?.message || 'FDN sweep failed.' });
      }
    } finally {
      setSweepRunning(false);
    }
  };

  const handleCancelWorker = () => {
    workerClientRef.current?.cancelActive();
    setEqRunning(false);
    setSweepRunning(false);
  };

  if (!isOpen) return null;

  const filteredEqEntries = eqReport
    ? eqReport.entries.filter((e) => e.budgetKiB === selectedBudgetKiB)
    : [];
  const paretoIdsForBudget = new Set(eqReport?.paretoByBudgetKiB[selectedBudgetKiB] ?? []);

  return (
    <div
      data-testid="fdn-designer-panel"
      className="fixed inset-y-0 right-0 z-50 w-full max-w-[820px] bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col text-slate-200"
    >
      {/* Header */}
      <div className="h-14 px-4 border-b border-slate-800 flex items-center justify-between bg-slate-900/90 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-sm bg-cyan-950 border border-cyan-600/60 flex items-center justify-center">
            <Grid3x3 size={15} className="text-cyan-400" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-100 tracking-tight">
                True Stereo FDN, Absorption &amp; Modulation Lab
              </h2>
              <span className="text-[10px] font-mono uppercase tracking-wider px-1.5 py-0.5 rounded-sm border border-cyan-600/50 bg-cyan-950/60 text-cyan-300">
                CAUSAL M3.4
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Mono delay storage · H_i(z) absorption · Fractional delay modulation · 2×2 Stereo &amp; LTV Lab
            </p>
          </div>
        </div>
        <button
          data-testid="fdn-designer-close"
          onClick={() => setOpen(false)}
          className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-sm transition-colors cursor-pointer"
          aria-label="Close FDN Designer"
        >
          <X size={18} />
        </button>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-slate-800 bg-slate-900/50 px-3 pt-2 gap-1 shrink-0 overflow-x-auto">
        {(
          [
            { id: 'designer', label: 'Designer', icon: Waves },
            { id: 'absorption', label: 'Absorption', icon: Sliders },
            { id: 'modulation', label: 'Modulation', icon: Sparkles },
            { id: 'matrix', label: 'Matrices', icon: Grid3x3 },
            { id: 'energy', label: 'Energy Flow', icon: Activity },
            { id: 'experiments', label: 'Sweeps', icon: Scale },
          ] as const
        ).map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            data-testid={`fdn-tab-${id}`}
            onClick={() => setActiveTab(id)}
            className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === id
                ? 'border-cyan-400 text-cyan-200 bg-slate-900/90'
                : 'border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-900/40'
            }`}
          >
            <Icon size={13} />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Notice banner */}
      {notice && (
        <div
          className={`px-4 py-2 text-xs border-b flex items-center gap-2 shrink-0 ${
            notice.kind === 'ok'
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-200'
              : notice.kind === 'warn'
                ? 'bg-amber-950/40 border-amber-800/60 text-amber-200'
                : 'bg-rose-950/40 border-rose-800/60 text-rose-200'
          }`}
        >
          {notice.kind === 'ok' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
          <span className="flex-1 font-mono text-[11px]">{notice.text}</span>
          <button onClick={() => setNotice(null)} className="text-slate-400 hover:text-slate-200">
            <X size={12} />
          </button>
        </div>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* ================= TAB 1: DESIGNER & STEREO LAB ================= */}
        {activeTab === 'designer' && (
          <>
            {/* Controls Card */}
            <div className="bg-slate-900/80 border border-slate-800 rounded-sm p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-300">
                  Topology &amp; Parameter Configuration
                </span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    data-testid="fdn-generate-btn"
                    onClick={() => evaluateAndSet(spec)}
                    className="px-2.5 py-1.5 text-xs font-medium bg-cyan-600 hover:bg-cyan-500 text-slate-950 rounded-sm transition-colors cursor-pointer"
                  >
                    Generate &amp; Analyze
                  </button>
                  <button
                    data-testid="fdn-audition-btn"
                    onClick={handleAudition}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                  >
                    {isAuditioning ? <Square size={12} className="text-rose-400" /> : <Play size={12} className="text-emerald-400" />}
                    <span>{isAuditioning ? 'Stop' : 'Audition'}</span>
                  </button>
                  <button
                    onClick={() => handleSaveSnapshot(true)}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                  >
                    <GitCompare size={12} className="text-cyan-400" />
                    <span>Compare A/B</span>
                  </button>
                  <button
                    onClick={() => handleSaveSnapshot(false)}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                  >
                    <Camera size={12} className="text-blue-400" />
                    <span>Snapshot</span>
                  </button>
                  <button
                    data-testid="fdn-insert-graph-btn"
                    onClick={handleInsertIntoGraph}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-emerald-950/70 hover:bg-emerald-900/70 border border-emerald-600/60 text-emerald-200 rounded-sm cursor-pointer"
                  >
                    <PlusCircle size={12} />
                    <span>Insert</span>
                  </button>
                  <button
                    onClick={handleSaveAsMacro}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                  >
                    <BookmarkPlus size={12} className="text-indigo-400" />
                    <span>Macro</span>
                  </button>
                  <button
                    onClick={() =>
                      candidate &&
                      triggerDownload(JSON.stringify(candidate, null, 2), 'application/json', `${candidate.id}.json`)
                    }
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                  >
                    <Download size={12} />
                    <span>JSON</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Dimension (Mono Lines)</span>
                  <select
                    data-testid="fdn-dimension-select"
                    value={spec.dimension}
                    onChange={(e) => {
                      const nextDim = Number(e.target.value) as FdnDimension;
                      updateSpec({ dimension: nextDim, label: `True Stereo FDN-${nextDim} ${spec.matrixFamily}` }, true);
                    }}
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value={2}>N = 2 (Mono)</option>
                    <option value={4}>N = 4 (Mono)</option>
                    <option value={8}>N = 8 (Mono)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Feedback Matrix A</span>
                  <select
                    data-testid="fdn-matrix-family-select"
                    value={spec.matrixFamily}
                    onChange={(e) =>
                      updateSpec({
                        matrixFamily: e.target.value as FeedbackMatrixFamily,
                        customMatrixA: null,
                      })
                    }
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="hadamard">Hadamard (FWHT)</option>
                    <option value="householder">Householder O(N)</option>
                    <option value="givens">Givens Cascade</option>
                    <option value="sparseOrthogonal">Sparse Orthogonal</option>
                    <option value="circulant">Circulant Orthogonal</option>
                    <option value="skewSymmetricCayley">Skew-Symmetric Cayley</option>
                    <option value="randomOrthogonal">Random Orthogonal</option>
                    <option value="identity">Identity (Diagnostic)</option>
                    <option value="permutation">Permutation (Diagnostic)</option>
                    <option value="custom">Custom (Verbatim)</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Sparse Mode</span>
                  <select
                    value={spec.sparseMode ?? 'permutationRotation'}
                    onChange={(e) => updateSpec({ sparseMode: e.target.value as SparseOrthogonalMode })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="permutationRotation">Permutation + Rotation</option>
                    <option value="butterfly">Butterfly Stages</option>
                    <option value="scattering">Scattering Matrix</option>
                    <option value="blockDiagonal">Block-Diagonal</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Injection Matrix B (N×2)</span>
                  <select
                    value={spec.injectionFamily}
                    onChange={(e) =>
                      updateSpec({ injectionFamily: e.target.value as InjectionFamily, customMatrixB: null })
                    }
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="dualColumnOrthogonal">Dual-Column Orthogonal</option>
                    <option value="splitLR">Split L/R Disjoint</option>
                    <option value="midSide">Mid/Side Decorrelated</option>
                    <option value="balancedStereo">Balanced Stereo</option>
                    <option value="custom">Custom B</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Extraction Matrix C (2×N)</span>
                  <select
                    value={spec.extractionFamily}
                    onChange={(e) =>
                      updateSpec({ extractionFamily: e.target.value as ExtractionFamily, customMatrixC: null })
                    }
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="orthogonal">Orthogonal Dual-Row</option>
                    <option value="alternatingSigns">Alternating Signs</option>
                    <option value="midSide">Mid/Side Decorrelated</option>
                    <option value="energyBalanced">Energy-Balanced</option>
                    <option value="crossChannel">Cross-Channel</option>
                    <option value="custom">Custom C</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">B/C Coupling</span>
                  <select
                    value={spec.coupling}
                    onChange={(e) =>
                      updateSpec({ coupling: e.target.value as InjectionExtractionCoupling, customMatrixC: null })
                    }
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="independent">Independent</option>
                    <option value="transpose">Transpose (C = B^T)</option>
                    <option value="sharedBasis">Shared Orthogonal Basis</option>
                    <option value="seeded">Seeded Rotation</option>
                    <option value="asymmetric">Asymmetric Spatial</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Delay Strategy</span>
                  <select
                    value={spec.delayStrategy}
                    onChange={(e) => updateSpec({ delayStrategy: e.target.value as DelayDistributionStrategy })}
                    className="w-full bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs"
                  >
                    <option value="primeOriented">Prime-Oriented</option>
                    <option value="geometric">Geometric</option>
                    <option value="linear">Linear</option>
                    <option value="seededRandom">Seeded Random</option>
                    <option value="decorrelated">Decorrelated</option>
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Min / Max Delay (ms)</span>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      step="0.5"
                      value={spec.minDelayMs}
                      onChange={(e) => updateSpec({ minDelayMs: Math.max(1, parseFloat(e.target.value) || 11.3) })}
                      className="w-1/2 bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs tabular-nums"
                    />
                    <input
                      type="number"
                      step="0.5"
                      value={spec.maxDelayMs}
                      onChange={(e) => updateSpec({ maxDelayMs: Math.max(2, parseFloat(e.target.value) || 37.9) })}
                      className="w-1/2 bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs tabular-nums"
                    />
                  </div>
                </label>

                <label className="space-y-1">
                  <span className="text-[11px] text-slate-400 block">Feedback Gain / Damping</span>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      step="0.01"
                      min="-0.999"
                      max="0.999"
                      value={spec.feedbackGain}
                      onChange={(e) => updateSpec({ feedbackGain: parseFloat(e.target.value) || 0.84 })}
                      className="w-1/2 bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs tabular-nums"
                    />
                    <input
                      type="number"
                      step="0.02"
                      min="0"
                      max="0.95"
                      value={spec.damping}
                      onChange={(e) => updateSpec({ damping: parseFloat(e.target.value) || 0 })}
                      className="w-1/2 bg-slate-950 border border-slate-700 rounded-sm px-2 py-1.5 font-mono text-xs tabular-nums"
                    />
                  </div>
                </label>
              </div>

              {/* Optional Input / Output Diffuser Bank stages */}
              <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-slate-800/80 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(spec.inputDiffuser?.enabled)}
                    onChange={(e) =>
                      updateSpec({
                        inputDiffuser: {
                          ...(spec.inputDiffuser ?? { stages: 3, minDelayMs: 2.3, maxDelayMs: 10.7, gain: 0.62 }),
                          enabled: e.target.checked,
                        },
                      })
                    }
                  />
                  <span className="text-slate-300">Input Diffuser Bank (3st)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(spec.outputDiffuser?.enabled)}
                    onChange={(e) =>
                      updateSpec({
                        outputDiffuser: {
                          ...(spec.outputDiffuser ?? { stages: 2, minDelayMs: 1.9, maxDelayMs: 6.7, gain: 0.58 }),
                          enabled: e.target.checked,
                        },
                      })
                    }
                  />
                  <span className="text-slate-300">Output Diffuser Bank (2st)</span>
                </label>
                <label className="flex items-center gap-2 ml-auto">
                  <span className="text-[11px] text-slate-400">Profile:</span>
                  <select
                    value={spec.memoryProfile ?? 'compact'}
                    onChange={(e) => updateSpec({ memoryProfile: e.target.value as 'compact' | 'flexible' })}
                    className="bg-slate-950 border border-slate-700 rounded-sm px-2 py-1 font-mono text-[11px]"
                  >
                    <option value="compact">Compact</option>
                    <option value="flexible">Flexible</option>
                  </select>
                </label>
              </div>
            </div>

            {/* Results KPI Grid */}
            {candidate && (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-2.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">Mono FDN Delay RAM</div>
                    <div className="text-base font-mono font-semibold text-cyan-300 tabular-nums mt-0.5">
                      {fmtBytes(candidate.monoFdnDelayBytes)}
                    </div>
                    <div className="text-[10px] font-mono text-emerald-400 mt-0.5">
                      Saves {fmtBytes(candidate.monoSavingsBytes)} vs stereo
                    </div>
                  </div>
                  <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-2.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">2×2 Transfer Rank</div>
                    <div
                      className={`text-sm font-mono font-semibold mt-0.5 ${
                        candidate.stereoLab?.frequency2x2.isGloballyRank1Collapsed
                          ? 'text-rose-400'
                          : 'text-emerald-300'
                      }`}
                    >
                      {candidate.stereoLab?.frequency2x2.isGloballyRank1Collapsed
                        ? 'RANK-1 COLLAPSED'
                        : 'FULL-RANK STEREO'}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                      mean σ₂/σ₁ = {fmtNum(candidate.stereoLab?.frequency2x2.meanSingularRatioSigma2OverSigma1, 3)}
                    </div>
                  </div>
                  <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-2.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">Decay T30 / Mixing</div>
                    <div className="text-base font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                      {fmtNum(candidate.decay.t30Sec, 3, ' s')}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                      t_mix = {fmtNum(candidate.mixingTimeMs, 1, ' ms')} · NED = {fmtNum(candidate.meanLateNed, 3)}
                    </div>
                  </div>
                  <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-2.5">
                    <div className="text-[10px] font-mono uppercase text-slate-400">IACC / Mono Drop</div>
                    <div className="text-base font-mono font-semibold text-slate-100 tabular-nums mt-0.5">
                      {fmtNum(candidate.stereoLab?.iaccFull, 3)}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 tabular-nums mt-0.5">
                      Mono {fmtNum(candidate.stereoLab?.monoCompatibility.monoSumDropDb, 2, ' dB')} · {candidate.fastPath}
                    </div>
                  </div>
                </div>

                {/* Warnings */}
                {candidate.warnings.length > 0 && (
                  <div className="bg-amber-950/30 border border-amber-700/50 rounded-sm p-3 space-y-1">
                    <div className="text-[11px] font-mono font-semibold uppercase text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle size={13} />
                      <span>Structural &amp; Acoustic Diagnostics ({candidate.warnings.length})</span>
                    </div>
                    {candidate.warnings.map((w, idx) => (
                      <div key={idx} className="text-xs text-amber-200/90 font-mono">
                        • {w}
                      </div>
                    ))}
                  </div>
                )}

                {/* Early vs Late Stereo Windows Table */}
                {candidate.stereoLab && (
                  <div className="bg-slate-900/80 border border-slate-800 rounded-sm p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-300">
                        True Stereo 2×2 Lab — Early vs Late Windows (IACC ±{candidate.stereoLab.iaccSpec.maxLagMs}ms)
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        FFT {candidate.stereoLab.frequency2x2.fftSize} · Indep Noise r = {fmtNum(candidate.stereoLab.independentStereoCorrelation, 3)}
                      </span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left font-mono text-[11px] tabular-nums">
                        <thead className="text-slate-400 border-b border-slate-800">
                          <tr>
                            <th className="py-1.5 pr-2">Window</th>
                            <th className="py-1.5 pr-2">Status</th>
                            <th className="py-1.5 pr-2">r(0)</th>
                            <th className="py-1.5 pr-2">IACC</th>
                            <th className="py-1.5 pr-2">Lag (ms)</th>
                            <th className="py-1.5">S/M (dB)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {candidate.stereoLab.windows.map((w) => (
                            <tr key={w.label}>
                              <td className="py-1.5 pr-2 text-slate-200">{w.label}</td>
                              <td className="py-1.5 pr-2">
                                {w.valid ? (
                                  <span className="text-emerald-400">VALID</span>
                                ) : (
                                  <span className="text-amber-400">{w.invalidReason}</span>
                                )}
                              </td>
                              <td className="py-1.5 pr-2">{fmtNum(w.zeroLagCorrelation, 3)}</td>
                              <td className="py-1.5 pr-2 text-cyan-300">{fmtNum(w.iacc, 3)}</td>
                              <td className="py-1.5 pr-2">{fmtNum(w.iaccLagMs, 3)}</td>
                              <td className="py-1.5">{fmtNum(w.sideToMidDb, 2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Channel Balance & Mono Compatibility strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 text-[11px] font-mono tabular-nums">
                      <div>
                        <span className="text-slate-400 block">Crosstalk L→R</span>
                        <span className="text-slate-200">{fmtNum(candidate.stereoLab.channelBalance.crosstalkLrDb, 2, ' dB')}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Crosstalk R→L</span>
                        <span className="text-slate-200">{fmtNum(candidate.stereoLab.channelBalance.crosstalkRlDb, 2, ' dB')}</span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Mono Band Drop (L/M/H)</span>
                        <span className="text-slate-200">
                          {fmtNum(candidate.stereoLab.monoCompatibility.bandDropDb.lowDb, 1)} /{' '}
                          {fmtNum(candidate.stereoLab.monoCompatibility.bandDropDb.midDb, 1)} /{' '}
                          {fmtNum(candidate.stereoLab.monoCompatibility.bandDropDb.highDb, 1)} dB
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block">Coloration / Ops</span>
                        <span className="text-slate-200">
                          per {fmtNum(candidate.colorationPeriodicity, 3)} · {candidate.opsPerSample} ops/s
                        </span>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {/* ================= TAB 2: MATRIX INSPECTOR ================= */}
        {activeTab === 'matrix' && candidate && (
          <div className="space-y-4">
            <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    data-testid="fdn-matrix-edit-toggle"
                    type="checkbox"
                    checked={editMatrices}
                    onChange={(e) => setEditMatrices(e.target.checked)}
                  />
                  <span className="font-mono text-slate-200">Edit Coefficients Verbatim</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  data-testid="fdn-normalize-a-btn"
                  onClick={handleNormalizeMatrixA}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 text-cyan-200 rounded-sm cursor-pointer"
                >
                  <Scale size={12} />
                  <span>Normalize (σ_max)</span>
                </button>
                <button
                  data-testid="fdn-project-a-btn"
                  onClick={handleProjectMatrixA}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono bg-cyan-950/70 hover:bg-cyan-900/70 border border-cyan-600/60 text-cyan-200 rounded-sm cursor-pointer"
                >
                  <Sparkles size={12} />
                  <span>Project to Orthogonal</span>
                </button>
                <button
                  onClick={handleOrthonormalizeBC}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                >
                  <span>Orthonormalize B/C</span>
                </button>
                <button
                  data-testid="fdn-restore-matrices-btn"
                  onClick={handleRestoreFamilyMatrices}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-mono bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-200 rounded-sm cursor-pointer"
                >
                  <RotateCcw size={12} />
                  <span>Restore Family</span>
                </button>
              </div>
            </div>

            {/* Matrix A Diagnostics Summary */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono tabular-nums">
              <div className="bg-slate-900 border border-slate-800 rounded-sm p-2">
                <span className="text-slate-400 block">||AᵀA − I||_F</span>
                <span data-testid="fdn-diag-ortho-err" className="text-cyan-300 font-semibold">
                  {candidate.matrixADiagnostics.orthogonalityErrorFrob.toExponential(2)}
                </span>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-sm p-2">
                <span className="text-slate-400 block">σ_max(A)</span>
                <span data-testid="fdn-diag-sigma-max" className="text-slate-100 font-semibold">
                  {candidate.matrixADiagnostics.largestSingularValueEstimate.toFixed(5)}
                </span>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-sm p-2">
                <span className="text-slate-400 block">ρ(A)</span>
                <span className="text-slate-100 font-semibold">
                  {candidate.matrixADiagnostics.spectralRadiusEstimate.toFixed(5)}
                </span>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-sm p-2">
                <span className="text-slate-400 block">Rank / Components</span>
                <span className="text-slate-100 font-semibold">
                  {candidate.matrixADiagnostics.numericalRank}/{candidate.layout.dimension} · {candidate.matrixADiagnostics.connectedComponents} cc
                </span>
              </div>
              <div className="bg-slate-900 border border-slate-800 rounded-sm p-2">
                <span className="text-slate-400 block">B/C Ortho Err</span>
                <span className="text-slate-100 font-semibold">
                  {candidate.matrixBDiagnostics.orthonormalityErrorFrob.toExponential(1)} /{' '}
                  {candidate.matrixCDiagnostics.orthonormalityErrorFrob.toExponential(1)}
                </span>
              </div>
            </div>

            <MatrixHeatmap
              title="Feedback Matrix A"
              subtitle={`Family: ${candidate.layout.matrixFamily} · Fast Path: ${candidate.fastPath} · Lossless: ${candidate.matrixADiagnostics.isOrthogonal ? 'Yes' : 'No'}`}
              matrix={candidate.layout.matrixA}
              editable={editMatrices}
              testIdPrefix="matrix-a"
              onChangeCell={(r, c, v) => handleCellEdit('A', r, c, v)}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <MatrixHeatmap
                title="Injection Matrix B"
                subtitle={`Stereo → ${candidate.layout.dimension} mono lines · Col dot = ${candidate.matrixBDiagnostics.innerProduct.toFixed(3)} · Rank ${candidate.matrixBDiagnostics.numericalRank}`}
                matrix={candidate.layout.matrixB}
                editable={editMatrices}
                testIdPrefix="matrix-b"
                onChangeCell={(r, c, v) => handleCellEdit('B', r, c, v)}
              />
              <MatrixHeatmap
                title="Extraction Matrix C"
                subtitle={`${candidate.layout.dimension} mono lines → Stereo · Row dot = ${candidate.matrixCDiagnostics.innerProduct.toFixed(3)} · Rank ${candidate.matrixCDiagnostics.numericalRank}`}
                matrix={candidate.layout.matrixC}
                editable={editMatrices}
                testIdPrefix="matrix-c"
                onChangeCell={(r, c, v) => handleCellEdit('C', r, c, v)}
              />
            </div>
          </div>
        )}

        {/* ================= TAB 3: ENERGY FLOW INSPECTOR ================= */}
        {activeTab === 'energy' && candidate && (
          <div className="space-y-4">
            <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
                  Mono Delay-Line Energy Flow Telemetry ({candidate.layout.dimension} Single-Channel Lines)
                </span>
                <span className="text-[11px] font-mono text-cyan-300 tabular-nums">
                  Total Mono RAM: {fmtBytes(candidate.monoFdnDelayBytes)} (vs {fmtBytes(candidate.stereoEquivalentFdnDelayBytes)} Stereo-Dup)
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Each internal delay line stores a single mono Float32 buffer. Stereo imaging emerges from rectangular injection B, lossless scattering A, and extraction C.
              </p>

              <div className="overflow-x-auto pt-2">
                <table
                  data-testid="fdn-energy-flow-table"
                  className="w-full text-left font-mono text-[11px] tabular-nums"
                >
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="py-1.5 pr-2">Line</th>
                      <th className="py-1.5 pr-2">Delay</th>
                      <th className="py-1.5 pr-2">Mono Buffer</th>
                      <th className="py-1.5 pr-2">Peak</th>
                      <th className="py-1.5 pr-2">RMS</th>
                      <th className="py-1.5 pr-2">Acc. Energy</th>
                      <th className="py-1.5 pr-2">Stored E</th>
                      <th className="py-1.5">Faults</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {candidate.energyFlowLines.map((line) => {
                      const maxAcc = Math.max(
                        1e-9,
                        ...candidate.energyFlowLines.map((l) => l.accumulatedEnergy),
                      );
                      const pct = Math.min(100, (line.accumulatedEnergy / maxAcc) * 100);
                      return (
                        <tr key={line.lineIndex}>
                          <td className="py-2 pr-2 text-cyan-300 font-semibold">L{line.lineIndex}</td>
                          <td className="py-2 pr-2">
                            {line.delayMs.toFixed(2)} ms ({line.delaySamples})
                          </td>
                          <td className="py-2 pr-2">{fmtBytes(line.monoBufferBytes)}</td>
                          <td className="py-2 pr-2">{line.peak.toFixed(4)}</td>
                          <td className="py-2 pr-2">{line.rms.toFixed(4)}</td>
                          <td className="py-2 pr-2">
                            <div className="flex items-center gap-2">
                              <div className="w-20 h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                                <div
                                  className="h-full bg-cyan-500"
                                  style={{ width: `${pct.toFixed(1)}%` }}
                                />
                              </div>
                              <span>{line.accumulatedEnergy.toFixed(4)}</span>
                            </div>
                          </td>
                          <td className="py-2 pr-2">{line.storedBufferEnergy.toExponential(2)}</td>
                          <td className={`py-2 ${line.faultCount > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                            {line.faultCount}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 4: EQUAL-MEMORY & SWEEPS ================= */}
        {activeTab === 'experiments' && (
          <div className="space-y-4">
            {/* Equal-Memory Section */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
                    Equal-Memory FDN Lab (16–256 KiB)
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Executes off the main thread in LabExperimentWorker; infeasible topologies are flagged explicitly.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {lastExecutedInWorker !== null && (
                    <span
                      data-testid="fdn-worker-badge"
                      className="text-[10px] font-mono px-1.5 py-0.5 rounded-sm border border-cyan-700/60 bg-cyan-950/60 text-cyan-300"
                    >
                      {lastExecutedInWorker ? 'WEB WORKER' : 'HEADLESS'}
                    </span>
                  )}
                  {eqRunning ? (
                    <button
                      data-testid="fdn-eq-cancel-btn"
                      onClick={handleCancelWorker}
                      className="px-2.5 py-1.5 text-xs font-mono bg-rose-950 border border-rose-600/70 text-rose-200 rounded-sm cursor-pointer"
                    >
                      Cancel ({eqProgress.done}/{eqProgress.total})
                    </button>
                  ) : (
                    <button
                      data-testid="fdn-run-eq-btn"
                      onClick={handleRunEqualMemory}
                      disabled={sweepRunning}
                      className="px-2.5 py-1.5 text-xs font-mono bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-slate-950 font-semibold rounded-sm cursor-pointer"
                    >
                      Run Equal-Memory (16–256 KiB)
                    </button>
                  )}
                </div>
              </div>

              {eqRunning && (
                <div className="space-y-1">
                  <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-cyan-400 transition-all"
                      style={{ width: `${eqProgress.total > 0 ? (eqProgress.done / eqProgress.total) * 100 : 10}%` }}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">{eqProgress.label}</div>
                </div>
              )}

              {eqReport && (
                <>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {eqReport.budgetsKiB.map((b) => (
                      <button
                        key={b}
                        onClick={() => setSelectedBudgetKiB(b)}
                        className={`px-2 py-1 text-xs font-mono rounded-sm border cursor-pointer ${
                          selectedBudgetKiB === b
                            ? 'bg-cyan-950 border-cyan-500 text-cyan-200'
                            : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {b} KiB
                      </button>
                    ))}
                  </div>
                  <div className="overflow-x-auto">
                    <table
                      data-testid="fdn-eq-table"
                      className="w-full text-left font-mono text-[11px] tabular-nums"
                    >
                      <thead className="text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-1.5 pr-2">Topology</th>
                          <th className="py-1.5 pr-2">Status</th>
                          <th className="py-1.5 pr-2">Delay RAM</th>
                          <th className="py-1.5 pr-2">T30</th>
                          <th className="py-1.5 pr-2">t_mix</th>
                          <th className="py-1.5 pr-2">IACC</th>
                          <th className="py-1.5">Pareto</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {filteredEqEntries.map((entry) => (
                          <tr key={entry.topologyId}>
                            <td className="py-1.5 pr-2 text-slate-200">{entry.topologyLabel}</td>
                            <td className="py-1.5 pr-2">
                              {entry.feasible ? (
                                <span className="text-emerald-400">FEASIBLE</span>
                              ) : (
                                <span className="text-rose-400" title={entry.infeasibleReason ?? ''}>
                                  INFEASIBLE
                                </span>
                              )}
                            </td>
                            <td className="py-1.5 pr-2">{fmtBytes(entry.actualDelayMemoryBytes)}</td>
                            <td className="py-1.5 pr-2">{fmtNum(entry.summary.t30Sec, 2, 's')}</td>
                            <td className="py-1.5 pr-2">{fmtNum(entry.summary.mixingTimeMs, 1, 'ms')}</td>
                            <td className="py-1.5 pr-2">{fmtNum(entry.summary.iaccFull, 3)}</td>
                            <td className="py-1.5">
                              {paretoIdsForBudget.has(entry.topologyId) ? (
                                <span className="text-cyan-300 font-semibold">PARETO</span>
                              ) : (
                                <span className="text-slate-500">—</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            {/* Bounded Parameter Sweep Section */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-sm p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-mono font-semibold uppercase tracking-wider text-slate-200">
                    Bounded FDN Parameter Sweep &amp; Pareto Front
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Sweeps dimensions, matrix families, B/C schemes &amp; coupling off the main thread.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-1 text-xs font-mono text-slate-400">
                    <span>Max:</span>
                    <input
                      type="number"
                      min={4}
                      max={36}
                      value={sweepMaxPoints}
                      onChange={(e) => setSweepMaxPoints(Math.max(4, Math.min(36, parseInt(e.target.value, 10) || 12)))}
                      className="w-14 bg-slate-950 border border-slate-700 rounded-sm px-1.5 py-1 text-slate-200 tabular-nums"
                    />
                  </label>
                  {sweepRunning ? (
                    <button
                      data-testid="fdn-sweep-cancel-btn"
                      onClick={handleCancelWorker}
                      className="px-2.5 py-1.5 text-xs font-mono bg-rose-950 border border-rose-600/70 text-rose-200 rounded-sm cursor-pointer"
                    >
                      Cancel ({sweepProgress.done}/{sweepProgress.total})
                    </button>
                  ) : (
                    <button
                      data-testid="fdn-run-sweep-btn"
                      onClick={handleRunSweep}
                      disabled={eqRunning}
                      className="px-2.5 py-1.5 text-xs font-mono bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-sm cursor-pointer"
                    >
                      Run Sweep
                    </button>
                  )}
                </div>
              </div>

              {sweepRunning && (
                <div className="space-y-1">
                  <div className="h-1.5 bg-slate-800 rounded-sm overflow-hidden">
                    <div
                      className="h-full bg-indigo-400 transition-all"
                      style={{ width: `${sweepProgress.total > 0 ? (sweepProgress.done / sweepProgress.total) * 100 : 10}%` }}
                    />
                  </div>
                  <div className="text-[11px] font-mono text-slate-400">{sweepProgress.label}</div>
                </div>
              )}

              {sweepResult && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
                    <span>
                      Completed: {sweepResult.completedCount}/{sweepResult.totalPlanned} · Pareto Front:{' '}
                      {sweepResult.pareto.paretoFront.length} · {sweepResult.elapsedMs} ms
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        onClick={() =>
                          triggerDownload(
                            exportFdnCandidatesToCsv(sweepResult.candidates),
                            'text/csv',
                            'candles_m3_2_fdn_sweep.csv',
                          )
                        }
                        className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                      >
                        Export CSV
                      </button>
                      <button
                        onClick={() =>
                          triggerDownload(
                            JSON.stringify(sweepResult, null, 2),
                            'application/json',
                            'candles_m3_2_fdn_sweep.json',
                          )
                        }
                        className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-sm cursor-pointer"
                      >
                        Export JSON
                      </button>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table
                      data-testid="fdn-sweep-table"
                      className="w-full text-left font-mono text-[11px] tabular-nums"
                    >
                      <thead className="text-slate-400 border-b border-slate-800">
                        <tr>
                          <th className="py-1.5 pr-2">Candidate</th>
                          <th className="py-1.5 pr-2">Mono RAM</th>
                          <th className="py-1.5 pr-2">t_mix</th>
                          <th className="py-1.5 pr-2">IACC</th>
                          <th className="py-1.5 pr-2">Rank</th>
                          <th className="py-1.5">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {sweepResult.pareto.paretoFront.map((c) => (
                          <tr key={c.id}>
                            <td className="py-1.5 pr-2 text-slate-200">{c.label}</td>
                            <td className="py-1.5 pr-2">{fmtBytes(c.monoFdnDelayBytes)}</td>
                            <td className="py-1.5 pr-2">{fmtNum(c.mixingTimeMs, 1, 'ms')}</td>
                            <td className="py-1.5 pr-2">{fmtNum(c.stereoLab?.iaccFull, 3)}</td>
                            <td className="py-1.5 pr-2">
                              {c.stereoLab?.frequency2x2.isGloballyRank1Collapsed ? (
                                <span className="text-rose-400">Rank-1</span>
                              ) : (
                                <span className="text-emerald-400">Full</span>
                              )}
                            </td>
                            <td className="py-1.5">
                              <button
                                onClick={() => {
                                  setSpec(c.spec);
                                  setCandidate(c);
                                  setActiveTab('designer');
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
            </div>
          </div>
        )}

        {/* ================= TAB 5: ABSORPTION & CALIBRATION (M3.3) ================= */}
        {activeTab === 'absorption' && (
          <AbsorptionCalibrationTab
            spec={spec}
            candidate={candidate}
            workerClient={workerClientRef.current}
            onUpdateSpec={(patch) => updateSpec(patch)}
            onEvaluateSpec={(nextSpec, msg) => evaluateAndSet(nextSpec, msg)}
            onInsertToGraph={handleInsertIntoGraph}
            onNotice={(n) => setNotice(n)}
          />
        )}

        {/* ================= TAB 6: MODULATION & FRACTIONAL DELAY (M3.4) ================= */}
        {activeTab === 'modulation' && (
          <ModulationDesignerTab
            spec={spec}
            candidate={candidate}
            workerClient={workerClientRef.current}
            onUpdateSpec={(patch) => updateSpec(patch)}
            onEvaluateSpec={(nextSpec, msg) => evaluateAndSet(nextSpec, msg)}
            onInsertToGraph={handleInsertIntoGraph}
            onNotice={(n) => setNotice(n)}
          />
        )}
      </div>

      {/* Footer status bar */}
      <div className="px-4 py-2 border-t border-slate-800 bg-slate-900/90 flex items-center justify-between text-[11px] font-mono text-slate-400 shrink-0">
        <span className="flex items-center gap-1.5">
          <Cpu size={12} className="text-cyan-400" />
          <span>Causal Engine Only · Zero Stereo Buffer Duplication</span>
        </span>
        <span className="tabular-nums">
          {candidate ? `N=${candidate.layout.dimension} · ${candidate.layout.delaysMs.map((d) => d.toFixed(1)).join('/')} ms` : ''}
        </span>
      </div>
    </div>
  );
}

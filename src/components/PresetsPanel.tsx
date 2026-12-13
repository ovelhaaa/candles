import React, { useState, useEffect, useRef } from 'react';
import { X, Check, Save, Upload, Trash2, List, Code2, FolderKanban, Download, FileUp, AlertTriangle } from 'lucide-react';
import { useStore } from '../store';
import { PRESETS } from '../config/presets';
import { DIFFUSION_LAB_PRESETS, DiffusionLabPreset } from '../config/diffusionPresets';
import { STEREO_FDN_LAB_PRESETS, StereoFdnLabPreset } from '../config/stereoFdnPresets';
import { ABSORPTION_LAB_PRESETS, AbsorptionLabPreset } from '../config/absorptionPresets';
import { MODULATION_LAB_PRESETS, ModulationLabPreset } from '../config/modulationPresets';
import { SIGNATURE_SERIES_PRESETS } from '../config/signatureSeriesPresets';
import type { SignatureSeriesCandidate } from '../dsp/architectures/candidateSchema';
import { generateCpp } from '../utils/cppGenerator';
import { audioEngine } from '../audio/AudioEngine';
import {
  CandlesProject,
  createCandlesProject,
  deleteProjectFromStorage,
  loadSavedProjectsFromStorage,
  migrateLegacyPresetToProject,
  parseAndValidateProjectJson,
  saveProjectToStorage,
  serializeProjectJson,
} from '../project/projectFormat';

export function PresetsPanel() {
  const {
    isPresetsOpen,
    setPresetsOpen,
    setNodes,
    setEdges,
    loadProject,
    setCurrentPresetName,
    nodes,
    edges,
    macros,
    analysisConfig,
    analysisSnapshots,
    runtimeEngine,
    setRuntimeEngine,
    conservativeCausality,
    setMigrationModalOpen,
  } = useStore();
  const [userPresets, setUserPresets] = useState<any[]>([]);
  const [savedProjects, setSavedProjects] = useState<CandlesProject[]>([]);
  const [newPresetName, setNewPresetName] = useState('');
  const [newProjectName, setNewProjectName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [viewMode, setViewMode] = useState<'signatureSeries' | 'presets' | 'diffusionLab' | 'stereoFdnLab' | 'absorptionLab' | 'modulationLab' | 'projects' | 'code'>('signatureSeries');
  const [projectStatus, setProjectStatus] = useState<{ type: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('reverb_user_presets');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) setUserPresets(parsed);
      }
    } catch (e) {
      console.error('Failed to load user presets', e);
    }
    setSavedProjects(loadSavedProjectsFromStorage());
  }, [isPresetsOpen]);

  const saveToDefaultPreset = () => {
    if (!newPresetName.trim()) return;
    const newPreset = {
      id: `user-${Date.now()}`,
      name: newPresetName,
      description: 'Custom user preset',
      nodes: nodes,
      edges: edges,
    };
    const updated = [...userPresets, newPreset];
    setUserPresets(updated);
    try {
      localStorage.setItem('reverb_user_presets', JSON.stringify(updated));
    } catch {
      // Ignore storage quota/restriction errors
    }
    setNewPresetName('');
    setIsSaving(false);
  };

  const loadPreset = (preset: any) => {
    audioEngine.requestStateResetOnNextSync();
    setNodes(preset.nodes);
    setEdges(preset.edges);
    setCurrentPresetName(preset.name || 'Preset');
    useStore.getState().clearHistory();
    setPresetsOpen(false);
  };

  const loadDiffusionLabPreset = (
    preset: DiffusionLabPreset | StereoFdnLabPreset | AbsorptionLabPreset | ModulationLabPreset | SignatureSeriesCandidate,
  ) => {
    audioEngine.requestStateResetOnNextSync();
    if (runtimeEngine !== 'causal_topological_v1') {
      setRuntimeEngine('causal_topological_v1');
    }
    setNodes(JSON.parse(JSON.stringify(preset.nodes)));
    setEdges(JSON.parse(JSON.stringify(preset.edges)));
    setCurrentPresetName(preset.name);
    useStore.getState().clearHistory();
    setPresetsOpen(false);
  };

  const deleteUserPreset = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = userPresets.filter((p) => p.id !== id);
    setUserPresets(updated);
    try {
      localStorage.setItem('reverb_user_presets', JSON.stringify(updated));
    } catch {
      // Ignore storage restriction errors
    }
  };

  const handleSaveProject = () => {
    const name = newProjectName.trim() || `Project ${new Date().toLocaleTimeString()}`;
    const project = createCandlesProject({
      name,
      nodes,
      edges,
      macros,
      analysisSettings: analysisConfig,
      snapshots: analysisSnapshots,
      temporalSemantics: runtimeEngine,
      conservativeCausality,
    });
    const res = saveProjectToStorage(project);
    if (!res.saved) {
      setProjectStatus({ type: 'err', text: res.error || 'Failed to save project.' });
      return;
    }
    setSavedProjects(loadSavedProjectsFromStorage());
    setNewProjectName('');
    const assetWarn = project.assets.some((a) => a.status === 'metadata-only' || a.status === 'missing');
    setProjectStatus({
      type: assetWarn ? 'warn' : 'ok',
      text: assetWarn
        ? `Saved "${project.metadata.name}" [${project.metadata.temporalSemantics}] with ${Object.keys(project.macros).length} macro(s). External/local audioFile binaries are stored as metadata references only.`
        : `Saved reproducible project "${project.metadata.name}" [${project.metadata.temporalSemantics}] (${Object.keys(project.macros).length} macro(s), ${project.snapshots.length} snapshot(s)).`,
    });
  };

  const handleExportProjectJson = () => {
    const project = createCandlesProject({
      name: newProjectName.trim() || useStore.getState().currentPresetName || 'candles_project',
      nodes,
      edges,
      macros,
      analysisSettings: analysisConfig,
      snapshots: analysisSnapshots,
      temporalSemantics: runtimeEngine,
      conservativeCausality,
    });
    const json = serializeProjectJson(project);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.metadata.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '_')}.candles.json`;
    a.click();
    URL.revokeObjectURL(url);
    setProjectStatus({
      type: 'ok',
      text: `Exported "${project.metadata.name}.candles.json" (schema v1, ${Object.keys(project.macros).length} macro(s)).`,
    });
  };

  const handleImportProjectFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const validation = parseAndValidateProjectJson(text);
      if (!validation.ok || !validation.project) {
        setProjectStatus({
          type: 'err',
          text: `Import rejected (current patch preserved): ${validation.errors[0] || 'Invalid project JSON.'}`,
        });
        return;
      }
      audioEngine.requestStateResetOnNextSync();
      loadProject(validation.project);
      setProjectStatus({
        type: validation.warnings.length > 0 ? 'warn' : 'ok',
        text:
          validation.warnings.length > 0
            ? `Loaded "${validation.project.metadata.name}" with warnings: ${validation.warnings[0]}`
            : `Imported project "${validation.project.metadata.name}" (${Object.keys(validation.project.macros).length} macro(s)).`,
      });
    } catch (err: any) {
      setProjectStatus({ type: 'err', text: err?.message || 'Failed to read project file.' });
    }
  };

  const handleLoadProject = (project: CandlesProject) => {
    audioEngine.requestStateResetOnNextSync();
    loadProject(project);
    setPresetsOpen(false);
  };

  const handleDeleteProject = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    deleteProjectFromStorage(id);
    setSavedProjects(loadSavedProjectsFromStorage());
  };

  const handleMigrateLegacyPreset = (preset: any, e: React.MouseEvent) => {
    e.stopPropagation();
    const { project, warnings } = migrateLegacyPresetToProject(preset, macros);
    const res = saveProjectToStorage(project);
    if (res.saved) {
      setSavedProjects(loadSavedProjectsFromStorage());
      setViewMode('projects');
      setProjectStatus({ type: 'ok', text: warnings.join(' ') });
    } else {
      setProjectStatus({ type: 'err', text: res.error || 'Migration failed.' });
    }
  };

  if (!isPresetsOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 bg-slate-950/70 z-40 transition-opacity"
        onClick={() => setPresetsOpen(false)}
      />
      <div className="fixed inset-x-0 bottom-0 sm:top-0 sm:left-auto sm:right-0 sm:w-[464px] sm:h-full bg-slate-900 border-t sm:border-t-0 sm:border-l border-slate-700 sm:bottom-auto shadow-2xl z-50 flex flex-col transition-transform transform rounded-t-3xl sm:rounded-none max-h-[85vh] sm:max-h-full">
        <div className="flex justify-between items-center p-4 border-b border-slate-800">
          <div className="flex items-center space-x-2">
            <List className="text-slate-400" size={20} />
            <h2 className="text-lg font-bold text-slate-100">Presets & Projects</h2>
          </div>
          <button
            onClick={() => setPresetsOpen(false)}
            className="p-2 hover:bg-slate-800 rounded-full transition-colors text-slate-400"
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex flex-wrap bg-slate-800/50 p-1 m-4 rounded-lg gap-1">
          <button
            onClick={() => setViewMode('signatureSeries')}
            data-testid="presets-tab-signature-series"
            className={`flex-1 min-w-[74px] py-1.5 px-1.5 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'signatureSeries' ? 'bg-amber-500 text-slate-950' : 'text-slate-300 hover:text-slate-100'}`}
          >
            Signature
          </button>
          <button
            onClick={() => setViewMode('presets')}
            data-testid="presets-tab-classic"
            className={`flex-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'presets' ? 'bg-slate-700 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}
          >
            Classic
          </button>
          <button
            onClick={() => setViewMode('diffusionLab')}
            data-testid="presets-tab-diffusion-lab"
            className={`flex-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'diffusionLab' ? 'bg-indigo-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}
          >
            Diffusion
          </button>
          <button
            onClick={() => setViewMode('stereoFdnLab')}
            data-testid="presets-tab-stereo-fdn"
            className={`flex-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'stereoFdnLab' ? 'bg-cyan-600 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
          >
            FDN
          </button>
          <button
            onClick={() => setViewMode('absorptionLab')}
            data-testid="presets-tab-absorption-lab"
            className={`flex-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'absorptionLab' ? 'bg-teal-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
          >
            Absorb
          </button>
          <button
            onClick={() => setViewMode('modulationLab')}
            data-testid="presets-tab-modulation-lab"
            className={`flex-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'modulationLab' ? 'bg-violet-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'}`}
          >
            Mod Lab
          </button>
          <button
            onClick={() => setViewMode('projects')}
            data-testid="presets-tab-projects"
            className={`flex-1 flex items-center justify-center space-x-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'projects' ? 'bg-emerald-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}
          >
            <FolderKanban size={11} />
            <span>Projects</span>
          </button>
          <button
            onClick={() => setViewMode('code')}
            className={`flex-1 flex items-center justify-center space-x-1 py-1.5 px-1 text-[10px] font-semibold rounded-md transition-colors whitespace-nowrap ${viewMode === 'code' ? 'bg-blue-600 outline outline-1 outline-blue-500 text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}
          >
            <Code2 size={11} />
            <span>C++</span>
          </button>
        </div>

        <div className="px-4 pb-4 flex-1 overflow-y-auto min-h-0 space-y-6 flex flex-col">
          {viewMode === 'signatureSeries' ? (
            <div className="space-y-4">
              <div className="text-xs text-slate-300 leading-relaxed bg-amber-950/30 border border-amber-700/40 rounded-lg p-2.5">
                <strong className="text-amber-200">Candles Signature Series (M3.5)</strong> — 4 author reverb families
                (12 causal-only architectures) with frozen Reference DSP Package on{' '}
                <span className="font-mono text-amber-300">Signature Selective v1</span>. Loading activates{' '}
                <span className="font-mono text-emerald-300">causal_topological_v1</span>. Human status:{' '}
                <span className="font-mono text-amber-300">LISTENING_QUALIFICATION_PENDING</span>.
              </div>
              {(['signature', 'signature_micro', 'velvet', 'horizon'] as const).map((fam) => {
                const items = SIGNATURE_SERIES_PRESETS.filter((p) => p.family === fam);
                const famTitle = items[0]?.familyLabel ?? fam;
                return (
                  <div key={fam} className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[11px] font-bold text-amber-300/90 uppercase tracking-wider">
                        {famTitle} ({items.length})
                      </h3>
                      <span className="text-[10px] font-mono text-slate-500">
                        {fam === 'signature'
                          ? 'Primary Reference ≤24K'
                          : fam === 'signature_micro'
                            ? 'Embedded ≤16K / 8K'
                            : fam === 'velvet'
                              ? 'High Density ≤32K–64K'
                              : 'Atmospheric 2–12s + Freeze'}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {items.map((preset) => (
                        <button
                          key={preset.id}
                          data-testid={`signature-preset-${preset.id}`}
                          onClick={() => loadDiffusionLabPreset(preset)}
                          className={`w-full text-left bg-slate-800/60 hover:bg-slate-800 border p-3 rounded-xl transition-all group flex items-start space-x-3 cursor-pointer ${
                            preset.isFrozenCppReference
                              ? 'border-amber-500/60 hover:border-amber-400'
                              : 'border-slate-700/60 hover:border-amber-500/50'
                          }`}
                        >
                          <div
                            className={`mt-0.5 p-1.5 rounded-lg transition-all ${
                              preset.isFrozenCppReference
                                ? 'bg-amber-500/20 text-amber-300 group-hover:bg-amber-500 group-hover:text-slate-950'
                                : 'bg-slate-700/60 text-amber-200 group-hover:bg-amber-500 group-hover:text-slate-950'
                            }`}
                          >
                            <Upload size={15} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-100 text-sm truncate">{preset.name}</span>
                              <span className="text-[10px] font-mono text-amber-300 shrink-0 tabular-nums">
                                N={preset.dimension} · {preset.systemClassExpected} · ≤{preset.delayBudgetTargetKiB}K
                              </span>
                            </div>
                            <div className="text-xs text-slate-400 mt-0.5 leading-snug">{preset.description}</div>
                            <div className="flex flex-wrap gap-1 mt-1.5">
                              {preset.qualificationBadges.map((b) => (
                                <span
                                  key={b}
                                  className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                                    b === 'REFERENCE_FROZEN'
                                      ? 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                                      : b === 'DSP_QUALIFIED' || b === 'STABILITY_QUALIFIED'
                                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                        : 'bg-slate-900 text-slate-400 border-slate-700'
                                  }`}
                                >
                                  {b}
                                </span>
                              ))}
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : viewMode === 'modulationLab' ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-400 leading-relaxed bg-violet-950/30 border border-violet-800/40 rounded-lg p-2.5">
                <strong className="text-violet-200">Modulation Lab (M3.4 Experimental)</strong> — 7 causal-only LTV
                presets with internal per-line fractional delay modulation and calibrated absorption. Loading
                automatically activates{' '}
                <span className="font-mono text-emerald-300">causal_topological_v1</span>. Status:{' '}
                <span className="font-mono text-amber-300">LISTENING_QUALIFICATION_PENDING</span>.
              </div>
              <div className="space-y-2">
                {MODULATION_LAB_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    data-testid={`modulation-preset-${preset.id}`}
                    onClick={() => loadDiffusionLabPreset(preset)}
                    className="w-full text-left bg-slate-800/60 hover:bg-slate-800 border border-violet-900/50 hover:border-violet-500/60 p-3 rounded-xl transition-all group flex items-start space-x-3 cursor-pointer"
                  >
                    <div className="mt-0.5 bg-violet-500/15 p-1.5 rounded-lg text-violet-300 group-hover:bg-violet-500 group-hover:text-slate-950 transition-all">
                      <Upload size={15} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 text-sm truncate">{preset.name}</span>
                        <span className="text-[10px] font-mono text-violet-300 shrink-0 tabular-nums">
                          N={preset.dimension} · LTV · {preset.modDepthMs.toFixed(2)}ms
                          {preset.memoryTargetKiB ? ` · ≤${preset.memoryTargetKiB}K` : ''}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 leading-snug">{preset.description}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : viewMode === 'absorptionLab' ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-400 leading-relaxed bg-teal-950/30 border border-teal-800/40 rounded-lg p-2.5">
                <strong className="text-teal-200">Absorption Lab (M3.3 Experimental)</strong> — 8 causal-only
                presets with per-line frequency-dependent loop absorption H_i(z) and calibrated RT60(f). Loading
                automatically activates{' '}
                <span className="font-mono text-emerald-300">causal_topological_v1</span>. Status:{' '}
                <span className="font-mono text-amber-300">LISTENING_QUALIFICATION_PENDING</span>.
              </div>
              <div className="space-y-2">
                {ABSORPTION_LAB_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    data-testid={`absorption-preset-${preset.id}`}
                    onClick={() => loadDiffusionLabPreset(preset)}
                    className="w-full text-left bg-slate-800/60 hover:bg-slate-800 border border-teal-900/50 hover:border-teal-500/60 p-3 rounded-xl transition-all group flex items-start space-x-3 cursor-pointer"
                  >
                    <div className="mt-0.5 bg-teal-500/15 p-1.5 rounded-lg text-teal-300 group-hover:bg-teal-500 group-hover:text-slate-950 transition-all">
                      <Upload size={15} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 text-sm truncate">{preset.name}</span>
                        <span className="text-[10px] font-mono text-teal-300 shrink-0 tabular-nums">
                          N={preset.dimension} · T60={preset.targetRt60Sec}s
                          {preset.memoryTargetKiB ? ` · ≤${preset.memoryTargetKiB}K` : ''}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 leading-snug">{preset.description}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : viewMode === 'stereoFdnLab' ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-400 leading-relaxed bg-cyan-950/30 border border-cyan-800/40 rounded-lg p-2.5">
                <strong className="text-cyan-200">Stereo FDN Lab (M3.2 Experimental)</strong> — 7 causal-only True
                Stereo FDN presets using single-channel mono delay lines, rectangular B/C matrices, and lossless
                feedback families. Loading automatically activates{' '}
                <span className="font-mono text-emerald-300">causal_topological_v1</span>.
              </div>
              <div className="space-y-2">
                {STEREO_FDN_LAB_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    data-testid={`stereo-fdn-preset-${preset.id}`}
                    onClick={() => loadDiffusionLabPreset(preset)}
                    className="w-full text-left bg-slate-800/60 hover:bg-slate-800 border border-cyan-900/50 hover:border-cyan-500/60 p-3 rounded-xl transition-all group flex items-start space-x-3 cursor-pointer"
                  >
                    <div className="mt-0.5 bg-cyan-500/15 p-1.5 rounded-lg text-cyan-300 group-hover:bg-cyan-600 group-hover:text-slate-950 transition-all">
                      <Upload size={15} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 text-sm truncate">{preset.name}</span>
                        <span className="text-[10px] font-mono text-cyan-300 shrink-0">
                          N={preset.dimension} · {preset.systemClassExpected}
                          {preset.memoryTargetKiB ? ` · ≤${preset.memoryTargetKiB}K` : ''}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 leading-snug">{preset.description}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : viewMode === 'diffusionLab' ? (
            <div className="space-y-3">
              <div className="text-xs text-slate-400 leading-relaxed bg-indigo-950/30 border border-indigo-800/40 rounded-lg p-2.5">
                <strong className="text-indigo-200">Diffusion Lab (M3.1 Experimental)</strong> — 7 causal-only
                presets built with specialized diffusion primitives. Loading any preset automatically activates{' '}
                <span className="font-mono text-emerald-300">causal_topological_v1</span>. Historical classic presets
                remain untouched.
              </div>
              <div className="space-y-2">
                {DIFFUSION_LAB_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    data-testid={`diffusion-preset-${preset.id}`}
                    onClick={() => loadDiffusionLabPreset(preset)}
                    className="w-full text-left bg-slate-800/60 hover:bg-slate-800 border border-indigo-900/50 hover:border-indigo-500/60 p-3 rounded-xl transition-all group flex items-start space-x-3 cursor-pointer"
                  >
                    <div className="mt-0.5 bg-indigo-500/15 p-1.5 rounded-lg text-indigo-300 group-hover:bg-indigo-600 group-hover:text-white transition-all">
                      <Upload size={15} />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 text-sm truncate">{preset.name}</span>
                        <span className="text-[10px] font-mono text-indigo-300 shrink-0">
                          {preset.systemClassExpected}
                          {preset.memoryTargetKiB ? ` · ≤${preset.memoryTargetKiB}K` : ''}
                        </span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5 leading-snug">{preset.description}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : viewMode === 'presets' ? (
            <>
              <div className="space-y-3">
                {!isSaving ? (
                  <button
                    onClick={() => setIsSaving(true)}
                    className="w-full py-3 bg-blue-600/20 hover:bg-blue-600/30 text-blue-400 border border-blue-900 font-semibold rounded-xl transition-colors flex items-center justify-center space-x-2"
                  >
                    <Save size={18} />
                    <span>Save Current as Preset</span>
                  </button>
                ) : (
                  <div className="bg-slate-800 p-3 rounded-xl border border-slate-700 flex space-x-2">
                    <input
                      type="text"
                      autoFocus
                      placeholder="Preset Name..."
                      value={newPresetName}
                      onChange={(e) => setNewPresetName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && saveToDefaultPreset()}
                      className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 outline-none focus:border-blue-500"
                    />
                    <button
                      onClick={saveToDefaultPreset}
                      disabled={!newPresetName.trim()}
                      className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3 rounded-lg flex items-center justify-center transition-colors"
                    >
                      <Check size={18} />
                    </button>
                    <button
                      onClick={() => setIsSaving(false)}
                      className="bg-slate-700 hover:bg-slate-600 text-slate-300 px-3 rounded-lg flex items-center justify-center transition-colors"
                    >
                      <X size={18} />
                    </button>
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Built-in Presets</h3>
                <div className="space-y-2">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      onClick={() => loadPreset(preset)}
                      className="w-full text-left bg-slate-800/50 hover:bg-slate-800 border border-slate-700/50 hover:border-slate-600 p-3 justify-between rounded-xl transition-all group flex items-start space-x-3"
                    >
                      <div className="mt-0.5 bg-blue-500/10 p-1.5 rounded-lg text-blue-400 group-hover:scale-110 group-hover:bg-blue-500 group-hover:text-white transition-all">
                        <Upload size={16} />
                      </div>
                      <div className="flex-1">
                        <div className="font-semibold text-slate-200 text-sm">{preset.name}</div>
                        <div className="text-xs text-slate-500 mt-0.5 leading-snug">{preset.description}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              {userPresets.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3">Your Legacy Presets</h3>
                  <div className="space-y-2">
                    {userPresets.map((preset) => (
                      <div
                        key={preset.id}
                        className="w-full flex items-stretch bg-slate-800/50 border border-slate-700/50 hover:border-slate-600 rounded-xl transition-all group overflow-hidden"
                      >
                        <button
                          onClick={() => loadPreset(preset)}
                          className="flex-1 text-left p-3 hover:bg-slate-800 flex items-start space-x-3 transition-colors"
                        >
                          <div className="mt-0.5 bg-emerald-500/10 p-1.5 rounded-lg text-emerald-400">
                            <Save size={16} />
                          </div>
                          <div className="flex-1">
                            <div className="font-semibold text-slate-200 text-sm">{preset.name}</div>
                            <div className="text-xs text-slate-500 mt-0.5 leading-snug">{preset.description}</div>
                          </div>
                        </button>
                        <button
                          onClick={(e) => handleMigrateLegacyPreset(preset, e)}
                          title="Migrate to v1 Project"
                          className="px-2.5 border-l border-slate-700/50 hover:bg-emerald-900/30 text-[10px] font-semibold text-emerald-400"
                        >
                          v1
                        </button>
                        <button
                          onClick={(e) => deleteUserPreset(preset.id, e)}
                          className="px-3 border-l border-slate-700/50 hover:bg-red-900/30 text-slate-500 hover:text-red-400 transition-colors flex items-center justify-center"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : viewMode === 'projects' ? (
            <div className="space-y-4">
              <div className="text-xs text-slate-400 leading-relaxed">
                Versioned <span className="font-mono text-slate-200">CandlesProject v1</span> saves your full graph,
                macros (including nested macros), stereo routing, analysis config, and snapshots.
              </div>

              {projectStatus && (
                <div
                  className={`p-2.5 rounded-lg text-xs border flex items-start gap-2 ${
                    projectStatus.type === 'err'
                      ? 'bg-red-950/50 border-red-800 text-red-200'
                      : projectStatus.type === 'warn'
                        ? 'bg-amber-950/40 border-amber-800 text-amber-200'
                        : 'bg-emerald-950/40 border-emerald-800 text-emerald-200'
                  }`}
                >
                  {projectStatus.type !== 'ok' && <AlertTriangle size={14} className="shrink-0 mt-0.5" />}
                  <span>{projectStatus.text}</span>
                </div>
              )}

              <div className="space-y-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Project name..."
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-200 outline-none focus:border-emerald-500"
                  />
                  <button
                    onClick={handleSaveProject}
                    data-testid="save-project-btn"
                    className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold rounded-lg flex items-center gap-1"
                  >
                    <Save size={14} /> Save
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={handleExportProjectJson}
                    data-testid="export-project-btn"
                    className="py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5"
                  >
                    <Download size={14} /> Export JSON
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    data-testid="import-project-btn"
                    className="py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold rounded-lg flex items-center justify-center gap-1.5"
                  >
                    <FileUp size={14} /> Import JSON
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".json,.candles.json,application/json"
                    onChange={handleImportProjectFile}
                    className="hidden"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Saved Projects ({savedProjects.length})
                  </h3>
                  {runtimeEngine === 'legacy_jacobi_1sample' && (
                    <button
                      onClick={() => {
                        setPresetsOpen(false);
                        setMigrationModalOpen(true);
                      }}
                      className="text-[10px] font-mono text-emerald-300 hover:text-emerald-200 underline cursor-pointer"
                    >
                      Upgrade Current to Causal
                    </button>
                  )}
                </div>
                {savedProjects.length === 0 ? (
                  <div className="text-xs text-slate-500 italic py-4 text-center">
                    No saved v1 projects yet.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {savedProjects.map((proj) => {
                      const isCausalProj =
                        (proj.executionConfig?.temporalSemantics ?? proj.metadata.temporalSemantics) ===
                        'causal_topological_v1';
                      return (
                        <div
                          key={proj.metadata.id}
                          className="flex items-stretch bg-slate-800/50 border border-slate-700/60 rounded-xl overflow-hidden"
                        >
                          <button
                            onClick={() => handleLoadProject(proj)}
                            className="flex-1 text-left p-3 hover:bg-slate-800 transition-colors"
                          >
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-200 text-sm">{proj.metadata.name}</span>
                              <span
                                className={`text-[9px] font-mono px-1.5 py-0.5 rounded border ${
                                  isCausalProj
                                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                    : 'bg-slate-800 text-slate-300 border-slate-700'
                                }`}
                              >
                                {isCausalProj ? 'CAUSAL v1' : 'LEGACY'}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                              {proj.graph.nodes.length} nodes • {Object.keys(proj.macros).length} macros • {proj.snapshots.length} snaps
                            </div>
                          </button>
                          <button
                            onClick={(e) => handleDeleteProject(proj.metadata.id, e)}
                            className="px-3 border-l border-slate-700/50 hover:bg-red-900/30 text-slate-500 hover:text-red-400"
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col h-full">
              <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">C++ Class Export</h3>
              <p className="text-xs text-slate-400 mb-3 leading-relaxed">
                A structural code generation of your current routing network. This generates the skeleton for an AudioProcessor with your specific modules and buffers ready for standard C++ DSP execution.
              </p>
              <textarea
                className="w-full flex-1 bg-slate-950 border border-slate-700 rounded-xl p-3 text-[10px] font-mono text-blue-200 leading-relaxed outline-none resize-none"
                readOnly
                value={generateCpp(nodes, edges)}
              />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

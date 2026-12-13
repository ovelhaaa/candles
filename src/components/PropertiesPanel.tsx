import { useStore } from '../store';
import { X, Settings2, Trash2, ArrowLeftRight, AlertTriangle, Eye, EyeOff, Sliders, Snowflake } from 'lucide-react';
import { useReactFlow } from '@xyflow/react';
import { NODE_TYPES } from '../config/nodeTypes';
import { useEffect, useState } from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { KernelBufferLimitEvent } from '../dsp/runtime/reverbKernel.js';
import {
  computeMixGains,
  estimatePreDelayMemoryBytes,
  MixCrossfadeLaw,
} from '../dsp/architectures/candidateSchema';

export function PropertiesPanel() {
  const selectedNode = useStore((state) => state.selectedNode);
  const selectedEdge = useStore((state) => state.selectedEdge);
  const nodes = useStore((state) => state.nodes);
  const currentPresetName = useStore((state) => state.currentPresetName);
  const updateNodeData = useStore((state) => state.updateNodeData);
  const updateEdgeData = useStore((state) => state.updateEdgeData);
  const isPropertiesOpen = useStore((state) => state.isPropertiesOpen);
  const setPropertiesOpen = useStore((state) => state.setPropertiesOpen);
  const { deleteElements } = useReactFlow();
  const [panelMode, setPanelMode] = useState<'musical' | 'advanced'>('advanced');

  const fdnNode = nodes.find((n) => n.type === 'stereoFdn');
  const inDiffNode = nodes.find((n) => n.id === 'in_diff' && n.type === 'diffuserBank');
  const outDiffNode = nodes.find((n) => n.id === 'out_diff' && n.type === 'diffuserBank');
  const hasMusicalControls = Boolean(fdnNode);
  const effectiveMode = hasMusicalControls && (!selectedNode && !selectedEdge ? 'musical' : panelMode);

  const handleDelete = () => {
    if (selectedNode) {
      if (selectedNode.id === 'in' || selectedNode.id === 'out') {
         return;
      }
      deleteElements({ nodes: [selectedNode] });
      setPropertiesOpen(false);
    } else if (selectedEdge) {
      deleteElements({ edges: [selectedEdge] });
      setPropertiesOpen(false);
    }
  };

  return (
    <>
      {/* Mobile overlay */}
      {isPropertiesOpen && (
        <div
          className="fixed inset-0 bg-slate-950/65 z-40 transition-opacity duration-300"
          onClick={() => setPropertiesOpen(false)}
        />
      )}
      
      {/* Right Sidebar */}
      <div className={`fixed inset-y-0 right-0 w-full sm:w-96 bg-slate-900 border-l border-slate-800 shadow-2xl z-50 flex flex-col transition-transform duration-300 ease-out transform ${isPropertiesOpen ? 'translate-x-0' : 'translate-x-full'}`}>
        
        {/* Handle / Header */}
        <div className="flex-shrink-0 p-4 border-b border-slate-800/80 flex justify-between items-center bg-slate-900/90 sticky top-0 backdrop-blur-md gap-2">
          <div className="flex items-center space-x-2 text-slate-200">
            <Settings2 size={18} className="text-emerald-500" />
            <h2 className="text-sm font-bold uppercase tracking-wider">Properties</h2>
          </div>
          {hasMusicalControls && (
            <div className="flex bg-slate-800 p-0.5 rounded-lg text-[10px] font-semibold">
              <button
                data-testid="properties-mode-musical"
                onClick={() => setPanelMode('musical')}
                className={`px-2 py-1 rounded-md transition-colors ${
                  effectiveMode === 'musical' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Musical
              </button>
              <button
                data-testid="properties-mode-advanced"
                onClick={() => setPanelMode('advanced')}
                className={`px-2 py-1 rounded-md transition-colors ${
                  effectiveMode === 'advanced' ? 'bg-slate-700 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Advanced
              </button>
            </div>
          )}
          <button 
            className="text-slate-400 bg-slate-800/50 hover:bg-slate-700/50 rounded-full p-1.5 transition-colors touch-manipulation" 
            onClick={() => setPropertiesOpen(false)}
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        {effectiveMode === 'musical' && fdnNode ? (
          <div className="overflow-y-auto overscroll-contain flex-1 flex flex-col">
            <MusicalControlsView
              presetName={currentPresetName}
              fdnNode={fdnNode}
              inDiffNode={inDiffNode}
              outDiffNode={outDiffNode}
              updateNodeData={updateNodeData}
            />
          </div>
        ) : !selectedNode && !selectedEdge ? (
          <div className="p-8 flex flex-col items-center justify-center text-slate-500 text-sm flex-1">
            <div className="w-16 h-16 rounded-full bg-slate-800 flex items-center justify-center mb-4">
              <Settings2 size={24} className="text-slate-600" />
            </div>
            Select a module or connection to edit its properties
          </div>
        ) : (
          <div className="overflow-y-auto overscroll-contain flex-1 flex flex-col">
            {selectedNode && <PropertiesPanelContent selectedNode={selectedNode} updateNodeData={updateNodeData} />}
            {selectedEdge && <EdgePropertiesPanelContent selectedEdge={selectedEdge} updateEdgeData={updateEdgeData} />}
            <div className="p-6 mt-auto">
              <button
                onClick={handleDelete}
                disabled={selectedNode?.id === 'in' || selectedNode?.id === 'out'}
                className="w-full flex items-center justify-center space-x-2 bg-red-950/30 hover:bg-red-900/40 text-red-400 border border-red-900/50 px-4 py-3 rounded-xl transition-colors font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Trash2 size={18} />
                <span>{selectedNode ? 'Delete Module' : 'Delete Connection'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function MusicalControlsView({
  presetName,
  fdnNode,
  inDiffNode,
  outDiffNode,
  updateNodeData,
}: {
  presetName: string;
  fdnNode: any;
  inDiffNode?: any;
  outDiffNode?: any;
  updateNodeData: (nodeId: string, data: any) => void;
}) {
  const [mixLaw, setMixLaw] = useState<MixCrossfadeLaw>('linear');
  const [preDelayMs, setPreDelayMs] = useState<number>(0);

  const fdnParams = (fdnNode.data?.params || {}) as Record<string, any>;
  const wetMix = Number(fdnParams.wetMix?.value ?? 1);
  const rt60Sec = Number(fdnParams.rt60Sec?.value ?? 2.8);
  const hfRatio = Number(fdnParams.hfDecayRatio?.value ?? 0.48);
  const lfRatio = Number(fdnParams.lfDecayRatio?.value ?? 1.05);
  const modDepthMs = Number(fdnParams.modDepthMs?.value ?? 0.45);
  const modRateHz = Number(fdnParams.modRateHz?.value ?? 0.42);
  const sizeScale = Number(fdnParams.sizeScale?.value ?? 1.0);
  const freezeOn = Number(fdnParams.freeze?.value ?? 0) >= 0.5;
  const inDiffGain = Number(inDiffNode?.data?.params?.gain?.value ?? 0.63);
  const dampingNorm = Math.max(0, Math.min(1, (0.88 - hfRatio) / 0.68));
  const preDelayMem = estimatePreDelayMemoryBytes(preDelayMs, 48000);

  const setFdnParams = (updates: Record<string, number>) => {
    const nextParams = { ...fdnParams };
    for (const [k, v] of Object.entries(updates)) {
      nextParams[k] = { ...(nextParams[k] || {}), value: v };
    }
    updateNodeData(fdnNode.id, { params: nextParams });
  };

  const handleMixChange = (val: number, law: MixCrossfadeLaw = mixLaw) => {
    const { dryMix, wetMix: nextWet } = computeMixGains(val, law);
    setFdnParams({ dryMix, wetMix: nextWet });
  };

  const handleDiffusionChange = (val: number) => {
    const g = Math.max(0, Math.min(0.72, val));
    if (inDiffNode) {
      updateNodeData(inDiffNode.id, {
        params: {
          ...inDiffNode.data.params,
          gain: { ...inDiffNode.data.params.gain, value: Number(g.toFixed(3)) },
        },
      });
    }
    if (outDiffNode) {
      updateNodeData(outDiffNode.id, {
        params: {
          ...outDiffNode.data.params,
          gain: { ...outDiffNode.data.params.gain, value: Number(Math.min(0.66, g * 0.89).toFixed(3)) },
        },
      });
    }
  };

  return (
    <div className="p-4 space-y-5 text-xs" data-testid="musical-controls-panel">
      <div className="bg-amber-950/25 border border-amber-800/40 rounded-xl p-3 space-y-1">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-amber-200 font-bold uppercase tracking-wider text-[11px]">
            <Sliders size={13} />
            <span>Musical Controls</span>
          </div>
          <span className="text-[10px] font-mono text-emerald-300">HOT RUNTIME</span>
        </div>
        <div className="text-[11px] text-slate-300 font-medium truncate">{presetName}</div>
        <div className="text-[10px] text-slate-400">
          Maps directly onto causal <span className="font-mono">stereoFdn</span> &amp; diffusers without breaking passivity.
        </div>
      </div>

      {/* Mix + Crossfade Law */}
      <div className="space-y-2">
        <div className="flex justify-between items-center">
          <span className="font-semibold text-slate-200 uppercase">Mix</span>
          <div className="flex items-center gap-2">
            <select
              aria-label="Mix Law"
              data-testid="musical-mix-law"
              value={mixLaw}
              onChange={(e) => {
                const nextLaw = e.target.value as MixCrossfadeLaw;
                setMixLaw(nextLaw);
                handleMixChange(wetMix, nextLaw);
              }}
              className="bg-slate-950 border border-slate-700 rounded px-1.5 py-0.5 text-[10px] font-mono text-slate-200"
            >
              <option value="linear">Linear</option>
              <option value="equalPower">Equal-Power</option>
            </select>
            <span className="font-mono font-bold text-amber-300">{Math.round(wetMix * 100)}%</span>
          </div>
        </div>
        <input
          type="range"
          data-testid="musical-control-mix"
          min={0}
          max={1}
          step={0.01}
          value={wetMix}
          onChange={(e) => handleMixChange(parseFloat(e.target.value))}
          className="w-full accent-amber-500"
        />
      </div>

      {/* Decay */}
      <div className="space-y-1.5">
        <div className="flex justify-between">
          <span className="font-semibold text-slate-200 uppercase">Decay (RT60)</span>
          <span className="font-mono font-bold text-emerald-400">{rt60Sec.toFixed(2)} s</span>
        </div>
        <input
          type="range"
          data-testid="musical-control-decay"
          min={0.35}
          max={12.0}
          step={0.05}
          value={rt60Sec}
          onChange={(e) => setFdnParams({ rt60Sec: parseFloat(e.target.value) })}
          className="w-full accent-emerald-500"
        />
      </div>

      {/* Damping (In-loop HF absorption) */}
      <div className="space-y-1.5">
        <div className="flex justify-between">
          <span className="font-semibold text-slate-200 uppercase">Damping (In-Loop HF)</span>
          <span className="font-mono text-slate-300">
            {Math.round(dampingNorm * 100)}% <span className="text-slate-500">(HF {hfRatio.toFixed(2)}×)</span>
          </span>
        </div>
        <input
          type="range"
          data-testid="musical-control-damping"
          min={0}
          max={1}
          step={0.01}
          value={dampingNorm}
          onChange={(e) => {
            const d = parseFloat(e.target.value);
            setFdnParams({ hfDecayRatio: Number((0.88 - 0.68 * d).toFixed(3)) });
          }}
          className="w-full accent-emerald-500"
        />
      </div>

      {/* Bass Decay */}
      <div className="space-y-1.5">
        <div className="flex justify-between">
          <span className="font-semibold text-slate-200 uppercase">Bass Decay (LF Mult)</span>
          <span className="font-mono text-slate-300">{lfRatio.toFixed(2)}×</span>
        </div>
        <input
          type="range"
          data-testid="musical-control-bass-decay"
          min={0.5}
          max={1.35}
          step={0.01}
          value={lfRatio}
          onChange={(e) => setFdnParams({ lfDecayRatio: parseFloat(e.target.value) })}
          className="w-full accent-emerald-500"
        />
      </div>

      {/* Diffusion */}
      {inDiffNode && (
        <div className="space-y-1.5">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-200 uppercase">Diffusion Gain</span>
            <span className="font-mono text-slate-300">{inDiffGain.toFixed(2)}</span>
          </div>
          <input
            type="range"
            data-testid="musical-control-diffusion"
            min={0}
            max={0.72}
            step={0.01}
            value={inDiffGain}
            onChange={(e) => handleDiffusionChange(parseFloat(e.target.value))}
            className="w-full accent-indigo-400"
          />
        </div>
      )}

      {/* Mod Amount & Rate */}
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-200 uppercase text-[11px]">Mod Depth</span>
            <span className="font-mono text-violet-300">{modDepthMs.toFixed(2)} ms</span>
          </div>
          <input
            type="range"
            data-testid="musical-control-mod-depth"
            min={0}
            max={1.2}
            step={0.02}
            value={modDepthMs}
            onChange={(e) => setFdnParams({ modDepthMs: parseFloat(e.target.value) })}
            className="w-full accent-violet-400"
          />
        </div>
        <div className="space-y-1.5">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-200 uppercase text-[11px]">Mod Rate</span>
            <span className="font-mono text-violet-300">{modRateHz.toFixed(2)} Hz</span>
          </div>
          <input
            type="range"
            data-testid="musical-control-mod-rate"
            min={0.05}
            max={2.0}
            step={0.02}
            value={modRateHz}
            onChange={(e) => setFdnParams({ modRateHz: parseFloat(e.target.value) })}
            className="w-full accent-violet-400"
          />
        </div>
      </div>

      {/* Freeze */}
      <button
        data-testid="musical-control-freeze"
        onClick={() => setFdnParams({ freeze: freezeOn ? 0 : 1 })}
        className={`w-full py-2.5 rounded-xl font-semibold border transition-colors flex items-center justify-center gap-2 ${
          freezeOn
            ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200'
            : 'bg-slate-800/70 border-slate-700 text-slate-300 hover:border-cyan-500/50'
        }`}
      >
        <Snowflake size={15} />
        <span>{freezeOn ? 'FREEZE ACTIVE (STATIC_SAFE_FREEZE)' : 'Engage Safe Freeze'}</span>
      </button>

      {/* Structural Controls — explicitly separated */}
      <div className="border-t border-slate-800 pt-4 space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
            Structural Parameters
          </span>
          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-700/50 text-amber-200">
            RECOMPILE / SEPARATE RAM
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-300">Size Scale</span>
            <span className="font-mono text-amber-300">{sizeScale.toFixed(2)}×</span>
          </div>
          <input
            type="range"
            data-testid="musical-control-size"
            min={0.65}
            max={1.45}
            step={0.05}
            value={sizeScale}
            onChange={(e) => setFdnParams({ sizeScale: parseFloat(e.target.value) })}
            className="w-full accent-amber-500"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between">
            <span className="font-semibold text-slate-300">Pre-Delay Budget Preview</span>
            <span className="font-mono text-amber-300">
              {preDelayMs} ms (+{preDelayMem.stereoFloat32KiB.toFixed(2)} KiB)
            </span>
          </div>
          <input
            type="range"
            data-testid="musical-control-predelay-preview"
            min={0}
            max={100}
            step={5}
            value={preDelayMs}
            onChange={(e) => setPreDelayMs(parseInt(e.target.value, 10))}
            className="w-full accent-amber-500"
          />
          <div className="text-[10px] text-slate-500">
            Accounted separately from compact tank RAM ({preDelayMem.stereoFloat32Bytes} B stereo Float32 @ 48 kHz).
          </div>
        </div>
      </div>
    </div>
  );
}

function EdgePropertiesPanelContent({ selectedEdge, updateEdgeData }: any) {
  const data = selectedEdge.data || {};
  const sourceChannel = data.sourceChannel || 'both';
  const targetChannel = data.targetChannel || 'both';

  return (
    <div className="pb-10">
      <div className="p-4 sm:p-6 border-b border-slate-800/50 bg-slate-800/20">
        <h3 className="text-xl font-bold text-slate-100">Connection Routing</h3>
        <p className="text-sm text-slate-400 mt-2 leading-relaxed max-w-prose">Settings for how audio is routed across this connection.</p>
      </div>

      <div className="p-4 sm:p-6 space-y-6 mt-2">
        <div className="space-y-3">
          <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">Source Signal</label>
          <select 
            className="w-full bg-slate-900 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-blue-500"
            value={sourceChannel}
            onChange={(e) => updateEdgeData(selectedEdge.id, { sourceChannel: e.target.value })}
          >
            <option value="both">Stereo (Both Channels)</option>
            <option value="l">Left Channel Only</option>
            <option value="r">Right Channel Only</option>
            <option value="mono_sum">Mono Sum (L+R)</option>
          </select>
        </div>

        <div className="space-y-3">
          <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">Destination Input</label>
          <select 
            className="w-full bg-slate-900 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-blue-500"
            value={targetChannel}
            onChange={(e) => updateEdgeData(selectedEdge.id, { targetChannel: e.target.value })}
          >
            <option value="both">Stereo Input (Dual Mono if Source is Mono)</option>
            <option value="l">Left Channel Input Only</option>
            <option value="r">Right Channel Input Only</option>
          </select>
        </div>
      </div>
    </div>
  );
}

function ReplaceNodeSection({ selectedNode }: any) {
  const replaceNode = useStore((state) => state.replaceNode);
  const [selectedType, setSelectedType] = useState('');

  if (selectedNode.id === 'in' || selectedNode.id === 'out') return null;

  const currentDef = NODE_TYPES[selectedNode.type as keyof typeof NODE_TYPES];
  const newDef = selectedType ? NODE_TYPES[selectedType as keyof typeof NODE_TYPES] : null;

  let warning = null;
  if (currentDef && newDef) {
    if (newDef.inputs < currentDef.inputs || newDef.outputs < currentDef.outputs) {
      warning = `Warning: Some connections will be lost (${newDef.inputs} in, ${newDef.outputs} out vs ${currentDef.inputs} in, ${currentDef.outputs} out).`;
    }
  }

  return (
    <div className="p-4 sm:p-6 border-b border-slate-800/50 space-y-3">
      <h4 className="text-sm font-semibold text-slate-300 uppercase tracking-widest flex items-center space-x-2">
        <ArrowLeftRight size={16} className="text-blue-400" />
        <span>Replace Component</span>
      </h4>
      
      <div className="flex space-x-2">
        <select 
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value)}
          className="flex-1 bg-slate-900 border border-slate-700 text-slate-200 text-sm rounded-lg px-3 py-2 outline-none focus:border-blue-500"
        >
          <option value="">Select new type...</option>
          {Object.entries(NODE_TYPES)
            .filter(([key, def]) => key !== 'audioIn' && key !== 'audioOut' && key !== selectedNode.type)
            .map(([key, def]) => (
            <option key={key} value={key}>{def.label}</option>
          ))}
        </select>
        <button 
          disabled={!selectedType}
          onClick={() => {
            if (selectedType) {
              replaceNode(selectedNode.id, selectedType);
              setSelectedType('');
            }
          }}
          className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-4 py-2 rounded-lg font-semibold transition-colors"
        >
          Replace
        </button>
      </div>

      {warning && (
        <div className="flex items-start space-x-2 text-amber-500 bg-amber-500/10 p-3 rounded-lg text-xs mt-2">
          <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
          <span className="leading-snug font-medium">{warning}</span>
        </div>
      )}
    </div>
  );
}

function PropertiesPanelContent({ selectedNode, updateNodeData }: any) {
  const { data } = selectedNode;
  const params: Record<string, any> = data.params || {};
  const [limitEvents, setLimitEvents] = useState<KernelBufferLimitEvent[]>(
    () => audioEngine.lastBufferLimitEvents,
  );

  useEffect(() => {
    const onLimit = (events: KernelBufferLimitEvent[]) => setLimitEvents(events);
    audioEngine.addBufferLimitListener(onLimit);
    return () => audioEngine.removeBufferLimitListener(onLimit);
  }, []);

  const nodeLimitEvent = limitEvents.find((e) => e.nodeId === selectedNode.id);

  const handleParamChange = (paramKey: string, value: number | string) => {
    updateNodeData(selectedNode.id, {
      params: {
        ...params,
        [paramKey]: {
          ...params[paramKey],
          value,
        },
      },
    });
  };

  const handleMatrixChange = (paramKey: string, r: number, c: number, val: number) => {
    const newMatrix = [...params[paramKey].value];
    newMatrix[r] = [...newMatrix[r]];
    newMatrix[r][c] = val;
    updateNodeData(selectedNode.id, {
      params: {
        ...params,
        [paramKey]: {
          ...params[paramKey],
          value: newMatrix,
        },
      },
    });
  };

  const applyMatrixTemplate = (paramKey: string, template: 'householder' | 'hadamard') => {
    const size = params[paramKey].size;
    let newMatrix = Array.from({length: size}, () => new Array(size).fill(0));
    
    if (template === 'householder') {
      const v = 2 / size;
      for (let i = 0; i < size; i++) {
        for (let j = 0; j < size; j++) {
          newMatrix[i][j] = Number(((i === j ? 1 : 0) - v).toFixed(3));
        }
      }
    } else if (template === 'hadamard') {
      // Create unnormalized hadamard
      let h = [[1]];
      for (let i = 1; i < size; i += i) {
        let nextH = [];
        for (let r = 0; r < i * 2; r++) {
          nextH[r] = [];
          for (let c = 0; c < i * 2; c++) {
             let sign = (r >= i && c >= i) ? -1 : 1;
             nextH[r][c] = h[r % i][c % i] * sign;
          }
        }
        h = nextH;
      }
      // Normalize
      const norm = 1 / Math.sqrt(size);
      for (let i = 0; i < size; i++) {
        for (let j = 0; j < size; j++) {
          newMatrix[i][j] = Number(((h[i]?.[j] || 0) * norm).toFixed(3));
        }
      }
      
      if (size !== 2 && size !== 4 && size !== 8 && size !== 16) {
         // Fallback if size is not power of 2
         for (let i = 0; i < size; i++) newMatrix[i][i] = 1; 
      }
    }

    updateNodeData(selectedNode.id, {
      params: {
        ...params,
        [paramKey]: {
          ...params[paramKey],
          value: newMatrix,
        },
      },
    });
  };

  return (
    <div className="pb-10">
      <div className="p-4 sm:p-6 border-b border-slate-800/50 bg-slate-800/20">
        <h3 className="text-lg font-bold text-slate-100 uppercase tracking-widest">{data.label}</h3>
        <p className="text-xs text-slate-400 mt-1 font-mono bg-slate-950/50 inline-block px-2 py-1 rounded-md">{selectedNode.id}</p>
        <p className="text-sm text-slate-400 mt-4 leading-relaxed max-w-prose">{data.description}</p>
        {nodeLimitEvent && (
          <div className="mt-3 flex items-start space-x-2 text-amber-300 bg-amber-950/40 border border-amber-800/50 p-2.5 rounded-lg text-xs">
            <AlertTriangle size={14} className="mt-0.5 flex-shrink-0" />
            <span className="leading-snug">
              Delay buffer ceiling reached on <b className="font-mono">{nodeLimitEvent.param}</b> ({nodeLimitEvent.maxRequestedMs.toFixed(1)} ms clamped to {nodeLimitEvent.effectiveMaxMs.toFixed(1)} ms, {nodeLimitEvent.hitCount} samples).
            </span>
          </div>
        )}
      </div>

      <ReplaceNodeSection selectedNode={selectedNode} />

      <div className="p-4 sm:p-6 space-y-8 mt-2">
        {Object.entries(params).map(([key, param]: [string, any]) => {
          if (selectedNode.type === 'macro') {
            return (
              <div key={key} className="space-y-4 mb-4 border-b border-slate-800 pb-4 last:border-0 last:pb-0">
                 <h3 className="text-[10px] font-bold text-slate-400 capitalize tracking-widest bg-slate-800/50 inline-block px-2 py-1 rounded">Module: {key.split('__').pop() || key}</h3>
                 {Object.keys(param).map(subKey => {
                   const subParam = param[subKey];
                   return (
                     <div key={`${key}_${subKey}`} className="space-y-4 pt-2">
                                              {subParam.type === 'string' ? (
                         <div className="space-y-2">
                           <div className="flex justify-between items-center pb-1">
                             <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{subParam.label || subKey}</label>
                           </div>
                           <input
                             type="text"
                             value={subParam.value}
                             onChange={(e) => {
                               const newParams = { ...params };
                               newParams[key] = { ...newParams[key] };
                               newParams[key][subKey] = { ...subParam, value: e.target.value };
                               updateNodeData(selectedNode.id, { params: newParams });
                             }}
                             className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-emerald-400 font-mono outline-none focus:border-blue-500"
                           />
                         </div>
                       ) : subParam.type === 'matrix' ? (
                         <div className="space-y-2">
                           <div className="flex justify-between items-center pb-1">
                             <div className="flex items-center space-x-2">
                               <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{subParam.label || subKey}</label>
                               <button 
                                 onClick={() => {
                                   const newParams = { ...params };
                                   newParams[key] = { ...newParams[key] };
                                   newParams[key][subKey] = { ...subParam, exposed: subParam.exposed === false ? true : false };
                                   updateNodeData(selectedNode.id, { params: newParams });
                                 }}
                                 className="text-slate-500 hover:text-blue-400 focus:outline-none"
                                 title={subParam.exposed === false ? 'Hidden on node' : 'Visible on node'}
                               >
                                 {subParam.exposed === false ? <EyeOff size={14} /> : <Eye size={14} />}
                               </button>
                             </div>
                           </div>
                           <div className="grid gap-2 overflow-x-auto pb-2" style={{ gridTemplateColumns: `repeat(${subParam.size}, minmax(4rem, 1fr))` }}>
                             {subParam.value.map((row: number[], r: number) => (
                               row.map((val: number, c: number) => (
                                 <input
                                   key={`${r}-${c}`}
                                   type="number"
                                   step={0.1}
                                   value={val}
                                   onChange={(e) => {
                                     const newMatrix = [...subParam.value];
                                     newMatrix[r] = [...newMatrix[r]];
                                     newMatrix[r][c] = parseFloat(e.target.value) || 0;
                                     
                                     const newParams = { ...params };
                                     newParams[key] = { ...newParams[key] };
                                     newParams[key][subKey] = { ...subParam, value: newMatrix };
                                     updateNodeData(selectedNode.id, { params: newParams });
                                   }}
                                   className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-2 text-sm text-center text-emerald-400 font-mono outline-none focus:border-blue-500 w-full"
                                 />
                               ))
                             ))}
                           </div>
                         </div>
                       ) : (
                         <>
                           <div className="flex justify-between items-end">
                             <div className="flex items-center space-x-2">
                               <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{subParam.label || subKey}</label>
                               <button 
                                 onClick={() => {
                                   const newParams = { ...params };
                                   newParams[key] = { ...newParams[key] };
                                   newParams[key][subKey] = { ...subParam, exposed: subParam.exposed === false ? true : false };
                                   updateNodeData(selectedNode.id, { params: newParams });
                                 }}
                                 className="text-slate-500 hover:text-blue-400 focus:outline-none"
                                 title={subParam.exposed === false ? 'Hidden on node' : 'Visible on node'}
                               >
                                 {subParam.exposed === false ? <EyeOff size={14} /> : <Eye size={14} />}
                               </button>
                             </div>
                             <div className="flex items-baseline space-x-1">
                               <span className="text-lg font-mono font-bold text-emerald-400">
                                 {Number(subParam.value).toFixed(Math.abs(subParam.step) < 0.1 ? 2 : 1)}
                               </span>
                             </div>
                           </div>
                           
                           <div className="relative pt-2 pb-2">
                             <input
                               type="range"
                               min={subParam.min}
                               max={subParam.max}
                               step={subParam.step}
                               value={subParam.value}
                               onChange={(e) => {
                                 const newParams = { ...params };
                                 newParams[key] = { ...newParams[key] };
                                 newParams[key][subKey] = { ...subParam, value: parseFloat(e.target.value) };
                                 updateNodeData(selectedNode.id, { params: newParams });
                               }}
                               className="w-full h-2.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-500 hover:accent-emerald-400 touch-manipulation focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
                             />
                           </div>
                           
                           <div className="flex justify-between text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                             <span>Min {subParam.min}</span>
                             <span>Max {subParam.max}</span>
                           </div>
                         </>
                       )}
                     </div>
                   )
                 })}
              </div>
            )
          }

          return (
          <div key={key} className="space-y-4">
                        {param.type === 'string' ? (
              <div className="space-y-2">
                <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{param.label || key}</label>
                <input
                   type="text"
                   value={param.value}
                   onChange={(e) => handleParamChange(key, e.target.value)}
                   className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-sm text-emerald-400 font-mono outline-none focus:border-blue-500"
                />
              </div>
            ) : param.type === 'matrix' ? (
              <div className="space-y-2">
                <div className="flex justify-between items-center pb-1">
                  <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{param.label || key}</label>
                  <div className="flex gap-2">
                    <button 
                      onClick={() => applyMatrixTemplate(key, 'hadamard')} 
                      className="text-[10px] bg-slate-700 hover:bg-slate-600 text-slate-300 font-semibold px-2 py-1 rounded transition-colors uppercase tracking-wider"
                    >
                      Hadamard
                    </button>
                    <button 
                      onClick={() => applyMatrixTemplate(key, 'householder')} 
                      className="text-[10px] bg-slate-700 hover:bg-slate-600 text-slate-300 font-semibold px-2 py-1 rounded transition-colors uppercase tracking-wider"
                    >
                      Householder
                    </button>
                  </div>
                </div>
                <div className="grid gap-2 overflow-x-auto pb-2" style={{ gridTemplateColumns: `repeat(${param.size}, minmax(4rem, 1fr))` }}>
                  {param.value.map((row: number[], r: number) => (
                    row.map((val: number, c: number) => (
                      <input
                        key={`${r}-${c}`}
                        type="number"
                        step={0.1}
                        value={val}
                        onChange={(e) => handleMatrixChange(key, r, c, parseFloat(e.target.value) || 0)}
                        className="bg-slate-900 border border-slate-700 rounded-lg px-2 py-2 text-sm text-center text-emerald-400 font-mono outline-none focus:border-blue-500 w-full"
                      />
                    ))
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div className="flex justify-between items-end">
                  <label className="text-sm font-semibold text-slate-200 uppercase tracking-wide">{param.label || key}</label>
                  <div className="flex items-baseline space-x-1">
                    <span className="text-lg font-mono font-bold text-emerald-400">
                      {Number(param.value).toFixed(Math.abs(param.step) < 0.1 ? 2 : 1)}
                    </span>
                  </div>
                </div>
                
                <div className="relative pt-2 pb-2">
                  <input
                    type="range"
                    min={param.min}
                    max={param.max}
                    step={param.step}
                    value={param.value}
                    onChange={(e) => handleParamChange(key, parseFloat(e.target.value))}
                    className="w-full h-2.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-500 hover:accent-emerald-400 touch-manipulation focus:outline-none focus:ring-4 focus:ring-emerald-500/20"
                  />
                </div>
                
                <div className="flex justify-between text-[11px] font-medium text-slate-500 uppercase tracking-wider">
                  <span>Min {param.min}</span>
                  <span>Max {param.max}</span>
                </div>
              </>
            )}
          </div>
          );
        })}

        {Object.keys(params).length === 0 && (
          <div className="text-sm text-slate-500 italic text-center py-8">
            No configurable parameters for this module.
          </div>
        )}
      </div>
    </div>
  );
}

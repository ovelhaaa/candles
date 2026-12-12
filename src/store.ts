import { create } from 'zustand';
import {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
  addEdge,
  applyNodeChanges,
  applyEdgeChanges,
} from '@xyflow/react';
import { NODE_TYPES } from './config/nodeTypes';
import { MacroDef, flattenGraph } from './utils/macroUtils';
import { AnalysisConfig, AnalysisSnapshot, DEFAULT_ANALYSIS_CONFIG } from './dsp/analysis/types';
import type { CandlesProject } from './project/projectFormat';
import { compileVisualGraph, CompileResult } from './dsp/compiler';
import type { TemporalSemantics } from './dsp/compiler/contract/temporalSemantics';
import type { DiagnosticLevel } from './dsp/executor/contract/executorTypes';
import type { MemoryProfile } from './dsp/memory/bufferPolicy';
import { audioEngine } from './audio/AudioEngine';
import type { RuntimeStatusSnapshot } from './audio/protocol';
import * as d3 from 'd3-force';

export type { MacroDef };
export type AppNode = Node;

type AppState = {
  nodes: AppNode[];
  edges: Edge[];
  macros: Record<string, MacroDef>;
  selectedNode: AppNode | null;
  selectedEdge: Edge | null;
  onNodesChange: (changes: NodeChange[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onConnect: (connection: Connection) => void;
  setNodes: (nodes: AppNode[]) => void;
  setEdges: (edges: Edge[]) => void;
  setMacros: (macros: Record<string, MacroDef>) => void;
  loadProject: (project: CandlesProject) => void;
  currentPresetName: string;
  setCurrentPresetName: (name: string) => void;
  analysisConfig: AnalysisConfig;
  setAnalysisConfig: (partial: Partial<AnalysisConfig>) => void;
  analysisSnapshots: AnalysisSnapshot[];
  addAnalysisSnapshot: (snap: AnalysisSnapshot) => void;
  removeAnalysisSnapshot: (id: string) => void;
  addNode: (type: string, position: { x: number, y: number }) => void;
  updateNodeData: (nodeId: string, data: any) => void;
  updateEdgeData: (edgeId: string, data: any) => void;
  replaceNode: (nodeId: string, newType: string) => void;
  setSelectedNode: (node: AppNode | null) => void;
  setSelectedEdge: (edge: Edge | null) => void;
  isAddNodeOpen: boolean;
  isPropertiesOpen: boolean;
  isPresetsOpen: boolean;
  isAnalysisOpen: boolean;
  isCompilerOpen: boolean;
  isDiffusionDesignerOpen: boolean;
  isFdnDesignerOpen: boolean;
  setAddNodeOpen: (isOpen: boolean) => void;
  setPropertiesOpen: (isOpen: boolean) => void;
  setPresetsOpen: (isOpen: boolean) => void;
  setAnalysisOpen: (isOpen: boolean) => void;
  setCompilerOpen: (isOpen: boolean) => void;
  setDiffusionDesignerOpen: (isOpen: boolean) => void;
  setFdnDesignerOpen: (isOpen: boolean) => void;
  insertDiffusionSubgraph: (subNodes: AppNode[], subEdges: Edge[], switchToCausal?: boolean) => void;

  // M2.1/M2.3 Graph Compiler Inspector & Dual-Engine Runtime state
  compilerSampleRate: number;
  compilerMemoryProfile: MemoryProfile;
  compilerResult: CompileResult | null;
  compilerStale: boolean;
  algebraicCycleNodeIds: string[];
  algebraicCycleEdgeIds: string[];
  setCompilerOptions: (opts: { sampleRate?: number; memoryProfile?: MemoryProfile }) => void;
  compileActiveGraph: () => CompileResult;

  // M2.3 Dual-engine AudioWorklet runtime controls
  runtimeEngine: TemporalSemantics;
  conservativeCausality: boolean;
  diagnosticLevel: DiagnosticLevel;
  runtimeStatus: RuntimeStatusSnapshot;
  isPerfMonitorOpen: boolean;
  isMigrationModalOpen: boolean;
  setRuntimeEngine: (engine: TemporalSemantics) => void;
  setConservativeCausality: (enabled: boolean) => void;
  setDiagnosticLevel: (level: DiagnosticLevel) => void;
  setRuntimeStatus: (status: RuntimeStatusSnapshot) => void;
  setPerfMonitorOpen: (isOpen: boolean) => void;
  setMigrationModalOpen: (isOpen: boolean) => void;

  autoArrange: () => void;

  clipboard: { nodes: AppNode[]; edges: Edge[] } | null;
  copySelection: () => void;
  pasteSelection: () => void;
  // Settings
  hideWarnings: boolean;
  setHideWarnings: (hide: boolean) => void;
  // History system
  past: { nodes: AppNode[]; edges: Edge[]; macros: Record<string, MacroDef> }[];
  future: { nodes: AppNode[]; edges: Edge[]; macros: Record<string, MacroDef> }[];
  pushHistory: () => void;
  pushSequenceHistory: () => void;
  undo: () => void;
  redo: () => void;
  clearHistory: () => void;

  groupSelectedToMacro: (name: string) => void;
  ungroupMacro: (nodeId: string) => void;
};

let changeSequenceTimeout: ReturnType<typeof setTimeout> | null = null;

export const useStore = create<AppState>((set, get) => ({
  nodes: [
    { id: 'in', type: 'audioIn', position: { x: 50, y: 200 }, data: { ...NODE_TYPES.audioIn } },
    { id: 'out', type: 'audioOut', position: { x: 600, y: 200 }, data: { ...NODE_TYPES.audioOut } },
  ],
  edges: [],
  selectedNode: null,
  selectedEdge: null,
  clipboard: null,
  copySelection: () => {
    const state = get();
    const selectedNodes = state.nodes.filter((n) => n.selected);
    const selectedEdges = state.edges.filter((e) => e.selected);
    
    if (selectedNodes.length === 0 && selectedEdges.length === 0) return;
    
    set({ clipboard: { nodes: selectedNodes, edges: selectedEdges } });
  },
  pasteSelection: () => {
    const state = get();
    if (!state.clipboard) return;
    
    state.pushHistory();
    
    const { nodes: clipNodes, edges: clipEdges } = state.clipboard;
    
    // Map old IDs to new IDs
    const idMap = new Map<string, string>();
    const newNodes = clipNodes.map((n) => {
      const newId = `${n.type}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      idMap.set(n.id, newId);
      return {
        ...n,
        id: newId,
        selected: true,
        position: { x: n.position.x + 50, y: n.position.y + 50 } // offset
      };
    });
    
    const newEdges = clipEdges.map((e) => {
      const newId = `e-${idMap.get(e.source) || e.source}-${idMap.get(e.target) || e.target}-${Date.now()}`;
      return {
        ...e,
        id: newId,
        source: idMap.get(e.source) || e.source,
        target: idMap.get(e.target) || e.target,
        selected: true
      };
    }).filter(e => idMap.has(e.source) && idMap.has(e.target));
    // only paste edges if both source and target were copied and pasted together
    
    // Deselect current nodes/edges
    const currentNodes = state.nodes.map(n => ({ ...n, selected: false }));
    const currentEdges = state.edges.map(e => ({ ...e, selected: false }));
    
    set({
      nodes: [...currentNodes, ...newNodes],
      edges: [...currentEdges, ...newEdges],
      compilerStale: true,
    });
  },
  hideWarnings: false,
  setHideWarnings: (hide) => set({ hideWarnings: hide }),
  macros: {},
  past: [],
  future: [],
  pushHistory: () => set((state) => ({
    past: [...state.past, { nodes: state.nodes, edges: state.edges, macros: state.macros }].slice(-50),
    future: []
  })),
  pushSequenceHistory: () => {
    if (!changeSequenceTimeout) {
      get().pushHistory();
    }
    if (changeSequenceTimeout) clearTimeout(changeSequenceTimeout);
    changeSequenceTimeout = setTimeout(() => {
      changeSequenceTimeout = null;
    }, 1000);
  },
  undo: () => set((state) => {
    if (state.past.length === 0) return state;
    const previous = state.past[state.past.length - 1];
    const newPast = state.past.slice(0, state.past.length - 1);
    return {
      past: newPast,
      nodes: previous.nodes,
      edges: previous.edges,
      macros: previous.macros || {},
      future: [{ nodes: state.nodes, edges: state.edges, macros: state.macros }, ...state.future],
      selectedNode: null,
      selectedEdge: null,
      compilerStale: true,
    };
  }),
  redo: () => set((state) => {
    if (state.future.length === 0) return state;
    const next = state.future[0];
    const newFuture = state.future.slice(1);
    return {
      past: [...state.past, { nodes: state.nodes, edges: state.edges, macros: state.macros }],
      nodes: next.nodes,
      edges: next.edges,
      macros: next.macros || {},
      future: newFuture,
      selectedNode: null,
      selectedEdge: null,
      compilerStale: true,
    };
  }),
  clearHistory: () => set({ past: [], future: [] }),
  onNodesChange: (changes: NodeChange[]) => {
    const isStructural = changes.some((c) => c.type === 'remove' || c.type === 'add' || c.type === 'replace');
    if (changes.some(c => c.type === 'remove')) {
      get().pushHistory();
    } else if (changes.some(c => c.type === 'position')) {
      get().pushSequenceHistory();
    }
    set((state) => ({
      nodes: applyNodeChanges(changes, state.nodes),
      compilerStale: isStructural ? true : state.compilerStale,
    }));
  },
  onEdgesChange: (changes: EdgeChange[]) => {
    const isStructural = changes.some((c) => c.type === 'remove' || c.type === 'add' || c.type === 'replace');
    if (changes.some(c => c.type === 'remove')) {
      get().pushHistory();
    }
    set((state) => ({
      edges: applyEdgeChanges(changes, state.edges),
      compilerStale: isStructural ? true : state.compilerStale,
    }));
  },
  onConnect: (connection: Connection) => {
    get().pushHistory();
    const newEdge = { ...connection, data: { sourceChannel: 'both', targetChannel: 'both' } };
    set({
      edges: addEdge(newEdge, get().edges),
      compilerStale: true,
    });
  },
  setNodes: (nodes) => set({ nodes, compilerStale: true }),
  setEdges: (edges) => set({ edges, compilerStale: true }),
  setMacros: (macros) => set({ macros, compilerStale: true }),
  currentPresetName: 'Custom Patch',
  setCurrentPresetName: (name) => set({ currentPresetName: name }),
  analysisConfig: JSON.parse(JSON.stringify(DEFAULT_ANALYSIS_CONFIG)),
  setAnalysisConfig: (partial) =>
    set((state) => {
      const candidate: AnalysisConfig = {
        ...state.analysisConfig,
        ...partial,
        excitation: partial.excitation
          ? { ...state.analysisConfig.excitation, ...partial.excitation }
          : state.analysisConfig.excitation,
        adaptiveCapture: partial.adaptiveCapture
          ? { ...state.analysisConfig.adaptiveCapture!, ...partial.adaptiveCapture }
          : state.analysisConfig.adaptiveCapture,
      };
      return { analysisConfig: candidate };
    }),
  analysisSnapshots: [],
  addAnalysisSnapshot: (snap) =>
    set((state) => ({
      analysisSnapshots: [snap, ...state.analysisSnapshots.filter((s) => s.id !== snap.id)].slice(0, 24),
    })),
  removeAnalysisSnapshot: (id) =>
    set((state) => ({
      analysisSnapshots: state.analysisSnapshots.filter((s) => s.id !== id),
    })),
  loadProject: (project) => {
    // M2.3.15: Strictly honor project temporalSemantics — pre-M2.3 projects NEVER silently migrate to causal
    const projSemantics: TemporalSemantics =
      project.executionConfig?.temporalSemantics ??
      project.metadata.temporalSemantics ??
      'legacy_jacobi_1sample';
    const projConservative = Boolean(project.executionConfig?.conservativeCausality);
    audioEngine.setConservativeCausality(projConservative);
    audioEngine.setExecutionEngine(projSemantics);
    set((state) => ({
      nodes: JSON.parse(JSON.stringify(project.graph.nodes)),
      edges: JSON.parse(JSON.stringify(project.graph.edges)),
      macros: { ...state.macros, ...JSON.parse(JSON.stringify(project.macros)) },
      currentPresetName: project.metadata.name,
      runtimeEngine: projSemantics,
      conservativeCausality: projConservative,
      runtimeStatus: audioEngine.getRuntimeStatus(),
      analysisConfig: project.analysisSettings
        ? JSON.parse(JSON.stringify(project.analysisSettings))
        : state.analysisConfig,
      analysisSnapshots: Array.isArray(project.snapshots)
        ? JSON.parse(JSON.stringify(project.snapshots))
        : state.analysisSnapshots,
      selectedNode: null,
      selectedEdge: null,
      past: [],
      future: [],
      compilerStale: true,
    }));
  },
  addNode: (type, position) => {
    get().pushHistory();
    const nodeDef = NODE_TYPES[type as keyof typeof NODE_TYPES];
    if (!nodeDef) return;
    
    const newNode: AppNode = {
      id: `${type}-${Date.now()}`,
      type,
      position,
      data: { ...nodeDef },
    };
    set({ nodes: [...get().nodes, newNode], compilerStale: true });
  },
  updateNodeData: (nodeId, data) => {
    get().pushSequenceHistory();
    set((state) => {
      const updatedNodes = state.nodes.map((n) => {
        if (n.id === nodeId) {
          return { ...n, data: { ...n.data, ...data } };
        }
        return n;
      });
      const updatedNode = updatedNodes.find((n) => n.id === nodeId);
      return {
        nodes: updatedNodes,
        selectedNode: state.selectedNode?.id === nodeId ? updatedNode : state.selectedNode,
        compilerStale: true,
      };
    });
  },
  updateEdgeData: (edgeId, data) => {
    get().pushSequenceHistory();
    set((state) => {
      const updatedEdges = state.edges.map((e) => {
        if (e.id === edgeId) {
          return { ...e, data: { ...e.data, ...data } };
        }
        return e;
      });
      const updatedEdge = updatedEdges.find((e) => e.id === edgeId);
      return {
        edges: updatedEdges,
        selectedEdge: state.selectedEdge?.id === edgeId ? updatedEdge : state.selectedEdge,
        compilerStale: true,
      };
    });
  },
  replaceNode: (nodeId, newType) => {
    get().pushHistory();
    const nodeDef = NODE_TYPES[newType as keyof typeof NODE_TYPES];
    if (!nodeDef) return;

    set((state) => {
      let nodeRef = state.nodes.find(n => n.id === nodeId);
      if (!nodeRef) return state;

      const newNode = {
        ...nodeRef,
        type: newType,
        data: { ...nodeDef }
      };

      const newEdges = state.edges.filter(edge => {
        if (edge.source === nodeId) {
          if (nodeDef.outputs === 0) return false;
        }

        if (edge.target === nodeId) {
          if (nodeDef.inputs === 0) return false;
          const handle = edge.targetHandle;
          if (handle) {
            const match = handle.match(/^in-(\d+)$/);
            if (match) {
              const inIdx = parseInt(match[1]);
              if (inIdx > nodeDef.inputs) return false;
            } else if (handle === 'in' && nodeDef.inputs < 1) {
               return false;
            }
          }
        }
        return true;
      });

      return {
        nodes: state.nodes.map(n => n.id === nodeId ? newNode : n),
        edges: newEdges,
        selectedNode: state.selectedNode?.id === nodeId ? newNode : state.selectedNode,
        compilerStale: true,
      };
    });
  },
  setSelectedNode: (node) => set({ selectedNode: node }),
  setSelectedEdge: (edge) => set({ selectedEdge: edge }),
  isAddNodeOpen: false,
  isPropertiesOpen: false,
  isPresetsOpen: false,
  isAnalysisOpen: false,
  isCompilerOpen: false,
  isDiffusionDesignerOpen: false,
  isFdnDesignerOpen: false,
  setAddNodeOpen: (isOpen) => set({ isAddNodeOpen: isOpen }),
  setPropertiesOpen: (isOpen) => set({ isPropertiesOpen: isOpen }),
  setPresetsOpen: (isOpen) => set({ isPresetsOpen: isOpen }),
  setAnalysisOpen: (isOpen) => set((state) => ({
    isAnalysisOpen: isOpen,
    isCompilerOpen: isOpen ? false : state.isCompilerOpen,
    isDiffusionDesignerOpen: isOpen ? false : state.isDiffusionDesignerOpen,
    isFdnDesignerOpen: isOpen ? false : state.isFdnDesignerOpen,
  })),
  setCompilerOpen: (isOpen) => {
    set((state) => ({
      isCompilerOpen: isOpen,
      isAnalysisOpen: isOpen ? false : state.isAnalysisOpen,
      isDiffusionDesignerOpen: isOpen ? false : state.isDiffusionDesignerOpen,
      isFdnDesignerOpen: isOpen ? false : state.isFdnDesignerOpen,
    }));
    if (isOpen) {
      const st = get();
      if (!st.compilerResult || st.compilerStale) {
        st.compileActiveGraph();
      }
    }
  },
  setDiffusionDesignerOpen: (isOpen) => set((state) => ({
    isDiffusionDesignerOpen: isOpen,
    isAnalysisOpen: isOpen ? false : state.isAnalysisOpen,
    isCompilerOpen: isOpen ? false : state.isCompilerOpen,
    isFdnDesignerOpen: isOpen ? false : state.isFdnDesignerOpen,
  })),
  setFdnDesignerOpen: (isOpen) => set((state) => ({
    isFdnDesignerOpen: isOpen,
    isAnalysisOpen: isOpen ? false : state.isAnalysisOpen,
    isCompilerOpen: isOpen ? false : state.isCompilerOpen,
    isDiffusionDesignerOpen: isOpen ? false : state.isDiffusionDesignerOpen,
  })),
  insertDiffusionSubgraph: (subNodes, subEdges, switchToCausal = true) => {
    if (!subNodes || subNodes.length === 0) return;
    get().pushHistory();
    const stamp = Date.now();
    const idMap = new Map<string, string>();
    const existing = get().nodes;
    const maxY = existing.reduce((acc, n) => Math.max(acc, n.position?.y ?? 120), 120);
    const offsetY = maxY + 130;

    const clonedNodes: AppNode[] = subNodes.map((n, idx) => {
      const newId = `${n.type}_diff_${stamp}_${idx}`;
      idMap.set(n.id, newId);
      return {
        ...JSON.parse(JSON.stringify(n)),
        id: newId,
        selected: true,
        position: {
          x: (n.position?.x ?? 220) + 40,
          y: offsetY,
        },
      };
    });

    const clonedEdges: Edge[] = subEdges
      .filter((e) => idMap.has(e.source) && idMap.has(e.target))
      .map((e, idx) => ({
        ...JSON.parse(JSON.stringify(e)),
        id: `e_diff_${stamp}_${idx}`,
        source: idMap.get(e.source)!,
        target: idMap.get(e.target)!,
        selected: true,
      }));

    if (switchToCausal && get().runtimeEngine !== 'causal_topological_v1') {
      audioEngine.setExecutionEngine('causal_topological_v1');
    }

    set((state) => ({
      nodes: [...state.nodes.map((n) => ({ ...n, selected: false })), ...clonedNodes],
      edges: [...state.edges.map((e) => ({ ...e, selected: false })), ...clonedEdges],
      runtimeEngine: switchToCausal ? 'causal_topological_v1' : state.runtimeEngine,
      runtimeStatus: audioEngine.getRuntimeStatus(),
      compilerStale: true,
    }));
  },
  compilerSampleRate: 48000,
  compilerMemoryProfile: 'flexible',
  compilerResult: null,
  compilerStale: true,
  algebraicCycleNodeIds: [],
  algebraicCycleEdgeIds: [],
  setCompilerOptions: (opts) =>
    set((state) => ({
      compilerSampleRate: opts.sampleRate ?? state.compilerSampleRate,
      compilerMemoryProfile: opts.memoryProfile ?? state.compilerMemoryProfile,
      compilerStale: true,
    })),
  compileActiveGraph: () => {
    const state = get();
    const res = compileVisualGraph(state.nodes as any, state.edges as any, state.macros as any, {
      sampleRate: state.compilerSampleRate,
      memoryProfile: state.compilerMemoryProfile,
      temporalSemantics: 'causal_topological_v1',
      presetName: state.currentPresetName,
    });
    const cycleNodeSet = new Set<string>();
    const cycleEdgeSet = new Set<string>();
    if (res.ir) {
      const opById = new Map(res.ir.operations.map((o) => [o.id, o]));
      for (const cyc of res.ir.dependencyAnalysis.algebraicCycles) {
        for (const opId of cyc.operationIds) {
          const op = opById.get(opId);
          if (op) cycleNodeSet.add(op.traceability.visualNodeId);
        }
        for (const nid of cyc.nodeIds) {
          cycleNodeSet.add(nid.includes('__') ? nid.split('__')[0] : nid);
        }
        for (const eid of cyc.edgeIds) {
          cycleEdgeSet.add(eid.includes('__') ? eid.split('__')[0] : eid);
        }
      }
    }
    set({
      compilerResult: res,
      compilerStale: false,
      algebraicCycleNodeIds: Array.from(cycleNodeSet),
      algebraicCycleEdgeIds: Array.from(cycleEdgeSet),
    });
    return res;
  },
  runtimeEngine: 'legacy_jacobi_1sample',
  conservativeCausality: false,
  diagnosticLevel: 'normal',
  runtimeStatus: audioEngine.getRuntimeStatus(),
  isPerfMonitorOpen: false,
  isMigrationModalOpen: false,
  setRuntimeEngine: (engine) => {
    audioEngine.setExecutionEngine(engine);
    set({ runtimeEngine: engine, runtimeStatus: audioEngine.getRuntimeStatus() });
  },
  setConservativeCausality: (enabled) => {
    audioEngine.setConservativeCausality(enabled);
    set({ conservativeCausality: enabled, runtimeStatus: audioEngine.getRuntimeStatus() });
  },
  setDiagnosticLevel: (level) => {
    audioEngine.setDiagnosticLevel(level);
    set({ diagnosticLevel: level, runtimeStatus: audioEngine.getRuntimeStatus() });
  },
  setRuntimeStatus: (status) => set({ runtimeStatus: status }),
  setPerfMonitorOpen: (isOpen) => set({ isPerfMonitorOpen: isOpen }),
  setMigrationModalOpen: (isOpen) => set({ isMigrationModalOpen: isOpen }),
  autoArrange: () => {
    get().pushSequenceHistory();
    const state = get();
    const nodes = [...state.nodes];
    const edges = [...state.edges];
    
    // Create force nodes
    const forceNodes = nodes.map(n => ({
      ...n,
      vx: 0,
      vy: 0,
       // pin audioIn and audioOut to specific places if we want, or just let them float.
      fx: n.type === 'audioIn' ? 50 : undefined,
      fy: n.type === 'audioIn' ? 200 : undefined,
    }));
    
    // Audio out could be pinned to the right
    const inNode = forceNodes.find(n => n.type === 'audioIn');
    const outNode = forceNodes.find(n => n.type === 'audioOut');
    if (outNode && inNode) {
        // We'll let it be pulled by forces but maybe push it rightwards.
    }
    
    const forceLinks = edges.map(e => ({
      source: e.source,
      target: e.target
    }));

    const simulation = d3.forceSimulation(forceNodes as any)
      .force('link', d3.forceLink(forceLinks).id((d: any) => d.id).distance(150))
      .force('charge', d3.forceManyBody().strength(-800))
      .force('collide', d3.forceCollide().radius(70).iterations(2))
      .force('x', d3.forceX(400).strength(0.05))
      .force('y', d3.forceY(300).strength(0.05));
      
    // Run simulation synchronously
    simulation.stop();
    for (let i = 0; i < 300; ++i) simulation.tick();
    
    const simNodes = forceNodes as any[];
    // Shift everything so it is mostly visible
    const xs = simNodes.map(n => n.x);
    const ys = simNodes.map(n => n.y);
    const minX = Math.min(...xs) - 50;
    const minY = Math.min(...ys) - 50;

    const newNodes = nodes.map((n, i) => {
        return {
            ...n,
            position: { x: simNodes[i].x - minX, y: simNodes[i].y - minY }
        };
    });
    
    set({ nodes: newNodes });
  },
  groupSelectedToMacro: (name) => set((state) => {
    const selectedNodes = state.nodes.filter(n => n.selected);
    if (selectedNodes.length === 0) return {};
    
    state.pushHistory();

    const selectedIds = new Set(selectedNodes.map(n => n.id));
    
    const internalEdges = state.edges.filter(e => selectedIds.has(e.source) && selectedIds.has(e.target));
    const incomingEdges = state.edges.filter(e => !selectedIds.has(e.source) && selectedIds.has(e.target));
    const outgoingEdges = state.edges.filter(e => selectedIds.has(e.source) && !selectedIds.has(e.target));
    
    const inPorts: any[] = [];
    const inMap = new Map();
    let inCounter = 1;
    incomingEdges.forEach(e => {
      const key = `${e.target}-${e.targetHandle}`;
      if (!inMap.has(key)) {
        const portId = `in-${inCounter++}`;
        inMap.set(key, portId);
        inPorts.push({ id: portId, internalNodeId: e.target, internalHandle: e.targetHandle! });
      }
    });

    const outPorts: any[] = [];
    const outMap = new Map();
    let outCounter = 1;
    outgoingEdges.forEach(e => {
      const key = `${e.source}-${e.sourceHandle}`;
      if (!outMap.has(key)) {
        const portId = `out-${outCounter++}`;
        outMap.set(key, portId);
        outPorts.push({ id: portId, internalNodeId: e.source, internalHandle: e.sourceHandle! });
      }
    });

    const macroId = `macro_${Date.now()}`;
    const macroParams: any = {};
    for (const n of selectedNodes) {
      if (n.data?.params && Object.keys(n.data.params).length > 0) {
        macroParams[n.id] = JSON.parse(JSON.stringify(n.data.params));
      }
    }

    const cx = selectedNodes.reduce((sum, n) => sum + n.position.x, 0) / selectedNodes.length;
    const cy = selectedNodes.reduce((sum, n) => sum + n.position.y, 0) / selectedNodes.length;

    const macroNode = {
      id: `n_${Date.now()}`,
      type: 'macro',
      position: { x: cx, y: cy },
      data: {
        type: 'macro',
        macroId,
        label: name,
        params: macroParams,
        inputs: inPorts.length,
        outputs: outPorts.length
      }
    };

    let newEdges = state.edges.filter(e => !internalEdges.includes(e) && !incomingEdges.includes(e) && !outgoingEdges.includes(e));

    incomingEdges.forEach(e => {
      newEdges.push({
        ...e,
        target: macroNode.id,
        targetHandle: inMap.get(`${e.target}-${e.targetHandle}`)
      });
    });

    outgoingEdges.forEach(e => {
      newEdges.push({
        ...e,
        source: macroNode.id,
        sourceHandle: outMap.get(`${e.source}-${e.sourceHandle}`)
      });
    });

    return {
      nodes: [...state.nodes.filter(n => !selectedIds.has(n.id)), macroNode],
      edges: newEdges,
      macros: { 
        ...state.macros, 
        [macroId]: {
          id: macroId,
          name,
          nodes: JSON.parse(JSON.stringify(selectedNodes.map(n => ({...n, selected: false})))),
          edges: JSON.parse(JSON.stringify(internalEdges)),
          inPorts,
          outPorts
        }
      }
    };
  }),

  ungroupMacro: (nodeId) => set((state) => {
    const node = state.nodes.find(n => n.id === nodeId);
    if (!node || node.type !== 'macro') return {};
    const macroDef = state.macros[node.data.macroId as string];
    if (!macroDef) return {};

    state.pushHistory();

    const cx = node.position.x;
    const cy = node.position.y;
    
    // Calculate offset
    const defCx = macroDef.nodes.reduce((sum, n) => sum + n.position.x, 0) / (macroDef.nodes.length || 1);
    const defCy = macroDef.nodes.reduce((sum, n) => sum + n.position.y, 0) / (macroDef.nodes.length || 1);
    const offsetX = cx - defCx;
    const offsetY = cy - defCy;

    const idMap = new Map();
    const unrolledNodes = macroDef.nodes.map(n => {
      const newId = `n_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
      idMap.set(n.id, newId);
      
      const nodeParams = (node.data.params && node.data.params[n.id]) ? JSON.parse(JSON.stringify(node.data.params[n.id])) : n.data?.params;
      
      return {
        ...n,
        id: newId,
        selected: true,
        position: { x: n.position.x + offsetX, y: n.position.y + offsetY },
        data: { ...n.data, params: nodeParams }
      };
    });

    const unrolledEdges = macroDef.edges.map(e => ({
      ...e,
      id: `e_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
      source: idMap.get(e.source),
      target: idMap.get(e.target)
    }));

    let newEdges = state.edges.filter(e => e.source !== nodeId && e.target !== nodeId);

    state.edges.forEach(e => {
      if (e.target === nodeId) {
        const port = macroDef.inPorts.find(p => p.id === e.targetHandle);
        if (port) {
          newEdges.push({
            ...e,
            target: idMap.get(port.internalNodeId),
            targetHandle: port.internalHandle
          });
        }
      }
      if (e.source === nodeId) {
        const port = macroDef.outPorts.find(p => p.id === e.sourceHandle);
        if (port) {
          newEdges.push({
            ...e,
            source: idMap.get(port.internalNodeId),
            sourceHandle: port.internalHandle
          });
        }
      }
    });

    return {
      nodes: [...state.nodes.filter(n => n.id !== nodeId), ...unrolledNodes.map(n => ({...n, selected: true}))],
      edges: [...newEdges, ...unrolledEdges]
    };
  })
}));

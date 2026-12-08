# DSP Graph Contract (`DspGraph` Schema v1)

## 1. Purpose

Prior to M1.1, the React Flow canvas state was ad-hoc mapped inside `AudioEngine.updateGraph()`, silently dropping ports, stereo channel routing, bypass flags, and matrix dimensions.

M1.1 introduces a canonical, serializable, React-Flow-independent data contract in `src/dsp/contract/` shared by:
- The browser `AudioEngine` & `AudioWorklet`,
- Offline IR analysis (`AudioEngine.analyzeIR`),
- Headless Node.js regression tests, and
- Future M2 compiler & C++/WASM exporters.

---

## 2. Schema Definition (`src/dsp/contract/types.ts`)

```ts
export const DSP_GRAPH_SCHEMA_VERSION = 1;

export interface DspGraph {
  schemaVersion: number; // 1
  nodes: DspNode[];
  edges: DspEdge[];
}

export interface DspNode {
  id: string;
  type: DspNodeType; // 29 supported primitives
  inputs: DspPort[];
  outputs: DspPort[];
  parameters: Record<string, DspParameterValue>;
  bypassed: boolean;
}

export type DspParameterValue =
  | { kind: 'scalar'; value: number }
  | { kind: 'matrix'; rows: number; cols: number; values: number[][] }
  | { kind: 'expression'; value: string };

export interface DspEdge {
  id: string;
  sourceNodeId: string;
  sourcePortId: string;
  targetNodeId: string;
  targetPortId: string;
  routing: ChannelRouting;
}

export interface ChannelRouting {
  source: 'both' | 'l' | 'r' | 'mono_sum';
  target: 'both' | 'l' | 'r';
}
```

### Explicit Preservation Guarantees
- **Explicit zero values (`0`)**: `0` is preserved verbatim (never coerced to defaults via `||`). Verified for `limiter: 0`, `feedback: 0`, `gain: 0`, `mix: 0`, `damping: 0`.
- **Bypass state**: `node.bypassed` is always serialized as an explicit boolean.
- **Matrix parameters**: `fdn4` (`4x4`) and `fdn8` (`8x8`) serialize numeric 2D arrays with explicit `rows`/`cols`.
- **Math expressions**: `math` nodes serialize `{ kind: 'expression', value }` validated against the safe math AST parser.

---

## 3. Centralized Port Resolution (`src/dsp/contract/ports.ts`)

All handle resolution flows through `resolvePort(nodeType, direction, rawPortId)`:

| Port Convention | Primitives | Meaning |
|---|---|---|
| `in` | Single-input nodes (`audioOut`, `multitap`, `pitchShift`, `envelope`, `stereoWidth`, `chorus`, `tremolo`, `phaser`, analyzers) | Primary stereo audio input |
| `in-1`, `in-2` | 2-input nodes (`delay`, `modDelay`, `allpass`, `comb`, `lpf`, `hpf`, `damping`, `biquad`, `clamp`, `panner`) | `in-1` = primary audio, `in-2` = modulation |
| `in-1..in-4` / `in-1..in-8` | `mixer`, `math`, `fdn4`, `fdn8` | Multi-channel / matrix / variable inputs |
| `out` | Single-output nodes | Primary output |
| `out-1..out-4` / `out-1..out-8` | `fdn4`, `fdn8` | Matrix outputs |
| `param-<name>` | Any primitive with `cvModulatable: true` | Control-rate / audio-rate parameter CV modulation |

### Backward-Compatible Legacy Migration (`INFO` Diagnostics)
- `'in-both'` / `undefined` -> primary input port (`'in'` or `'in-1'`), emitting `LEGACY_PORT_MIGRATED`.
- `'out-both'` / `undefined` -> primary output port (`'out'` or `'out-1'`), emitting `LEGACY_PORT_MIGRATED`.
- `'in'` on a 2-input node -> `'in-1'` (`LEGACY_PORT_MIGRATED`); `'in-1'` on a 1-input node -> `'in'` (`LEGACY_PORT_MIGRATED`).
- Legacy `modDelay` parameters: `baseDelay` -> `delayMs` (`LEGACY_PARAM_MIGRATED`); obsolete `modDepth`/`modRate` -> ignored (`LEGACY_PARAM_IGNORED`).

---

## 4. Stereo Channel Routing Contract (`src/dsp/contract/routing.ts`)

Every `DspEdge` carries an explicit `routing: { source, target }` applied additively (fan-in sums into the target port accumulator; fan-out distributes independently to all outgoing edges; execution is independent of edge array order):

| `source` | `target` | Target L Contribution | Target R Contribution |
|---|---|---|---|
| `both` | `both` | `+ srcL` | `+ srcR` |
| `l` | `l` | `+ srcL` | `+ 0` |
| `r` | `r` | `+ 0` | `+ srcR` |
| `l` | `r` | `+ 0` | `+ srcL` |
| `r` | `l` | `+ srcR` | `+ 0` |
| `l` | `both` | `+ srcL` | `+ srcL` |
| `r` | `both` | `+ srcR` | `+ srcR` |
| `mono_sum` | `both` | `+ 0.5 * (srcL + srcR)` | `+ 0.5 * (srcL + srcR)` |
| `mono_sum` | `l` | `+ 0.5 * (srcL + srcR)` | `+ 0` |
| `mono_sum` | `r` | `+ 0` | `+ 0.5 * (srcL + srcR)` |
| `both` | `l` | `+ 0.5 * (srcL + srcR)` | `+ 0` |
| `both` | `r` | `+ 0` | `+ 0.5 * (srcL + srcR)` |

---

## 5. Normalization, Macro Expansion & Diagnostics (`src/dsp/graph/normalizeGraph.ts`, `src/dsp/diagnostics/validateGraph.ts`)

`normalizeDspGraph(visualNodes, visualEdges, macros)` executes in three deterministic stages:
1. **Safe Macro Expansion (`expandMacrosSafe`)**: Recursively flattens `macro` nodes with namespaced IDs (`<macroInstanceId>_<internalId>`), preserving stereo routing on boundary edges and guarding against missing definitions (`MACRO_NOT_FOUND`), circular macro definitions (`MACRO_RECURSION`), and depth overflow (`MAX_MACRO_DEPTH = 16`).
2. **Canonical Normalization**: Resolves primitive specs, ports, routing, parameter types/defaults, and legacy migrations.
3. **Structural & Semantic Validation (`validateDspGraph`)**: Emits typed diagnostics with severity:
   - **`ERROR`**: Unknown node type, duplicate node ID, dangling edge node reference, invalid/unknown port, invalid matrix dimension or non-finite matrix entry, rejected unsafe/invalid math expression, macro recursion/missing macro. When any `ERROR` is present (`valid === false`), `AudioEngine.syncVisualGraph()` **refuses to overwrite** the running audio graph and preserves the last valid configuration.
   - **`WARNING`**: Duplicate edge ID, out-of-range scalar parameters, algebraic zero-delay feedback cycles (`ALGEBRAIC_LOOP`).
   - **`INFO`**: Legacy parameter/port migrations, causal feedback loops detected (`CAUSAL_FEEDBACK_LOOP`).

---

## 6. Visual vs Parametric vs Structural Change Classification

`classifyGraphChange(prevVisualGraph, nextVisualGraph)` compares canonical signatures:
- **`none` (Visual-only)**: Changes only to node `position`, `selected`, `dragging`, labels, or viewport. **Zero messages** sent to `AudioWorklet`.
- **`parametric`**: Identical structural signature (same node IDs, types, bypass flags, port layouts, edges, routing, and macro topology), differing only in parameter values. Sends lightweight **`UPDATE_PARAMS`** — preserves all delay lines, filter memories, and reverb tails.
- **`structural`**: Node/edge addition or removal, type replacement, bypass toggle, routing change, or macro edit. Sends **`SET_GRAPH`** — reconciles states according to `docs/DSP_STATE_LIFECYCLE.md`.

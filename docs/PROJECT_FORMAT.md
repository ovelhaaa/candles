# Candles Project Format v1 & Untrusted Import Security — M1.3

**Primary Implementation:** `src/project/projectFormat.ts`, `src/store.ts`, `src/components/PresetsPanel.tsx`  
**Validation Tests:** `tests/persistence/projectPersistence.test.ts`

---

## 1. Motivation

In M1.1/M1.2, user-saved presets (`reverb_user_presets` in `localStorage`) persisted only top-level `nodes` and `edges`. Custom macros, nested macros, analysis configurations, saved snapshots, and audio-asset provenance were not captured in a single versioned artifact. M1.3 introduces **`CandlesProject` Schema v1** to guarantee full scientific reproducibility and safe sharing of DSP experiments.

---

## 2. Schema v1 Structure (`CandlesProject`)

```json
{
  "schemaVersion": 1,
  "app": "candles",
  "metadata": {
    "id": "proj_...",
    "name": "My FDN Experiment",
    "description": "Optional notes",
    "createdAtIso": "2026-...",
    "updatedAtIso": "2026-...",
    "temporalSemantics": "legacy_jacobi_1sample",
    "runtimeVersion": "candles-m1.3.0"
  },
  "graph": { "nodes": [...], "edges": [...] },
  "macros": {
    "macro-id": {
      "id": "macro-id",
      "name": "Diffuse Tank",
      "nodes": [...],
      "edges": [...],
      "inPorts": [{ "id": "in-1", "internalNodeId": "...", "internalHandle": "..." }],
      "outPorts": [{ "id": "out-1", "internalNodeId": "...", "internalHandle": "..." }]
    }
  },
  "analysisSettings": { "...AnalysisConfig..." },
  "snapshots": [ "...AnalysisSnapshot[] (max 32)..." ],
  "assets": [
    {
      "nodeId": "af1",
      "fileName": "piano_dry.wav",
      "status": "metadata-only",
      "note": "Local file metadata preserved only; binary audio is not embedded..."
    }
  ]
}
```

### Preserved DSP State
- All visual nodes, positions, parameters, `bypassed` flags, and custom FDN matrices.
- All edges including `sourceHandle`, `targetHandle`, and stereo `sourceChannel`/`targetChannel` routing.
- Complete `macros` dictionary including arbitrarily nested macro definitions and exact `inPorts`/`outPorts`.
- Active `AnalysisConfig` and up to 32 lightweight `AnalysisSnapshot` records (downsampled curves + full summary metrics).

---

## 3. Untrusted JSON Import Validation (Security-by-Default)

Every imported `.candles.json` string is parsed and validated by `parseAndValidateProjectJson()` **before** touching application state (atomic failure on invalid files):

| Guard | Enforced Limit / Policy |
| --- | --- |
| Payload size | `<= 10 MB` (`MAX_PROJECT_JSON_BYTES`) |
| Schema version & app ID | `schemaVersion === 1` and `app === 'candles'` |
| Node count | `<= 500` per root graph or macro; unique non-empty IDs (`<= 128` chars); finite `position.x/y` |
| Node types | Strictly whitelisted against `NODE_TYPES` + `'macro'` |
| Edge count | `<= 2000` per root graph or macro |
| Macro count & depth | `<= 100` macros; DFS macro nesting depth `<= 16`; missing references and recursive cycles rejected |
| Matrix dimensions | Square matrices `<= 16×16` with finite numeric entries only |
| Math expressions | Validated via `compileSafeMathExpression()` AST parser — **zero `eval` / `new Function`** |
| Prototype pollution | `__proto__`, `constructor`, and `prototype` keys stripped from imported data and macro maps |
| `localStorage` budget | Library serialized size guarded at `<= 1.5 MB`; oversized libraries prompt JSON file export |

---

## 4. Explicit Audio Asset Policy

Binary audio buffers from `audioFile` nodes are **never** silently dropped or blindly base64-stuffed into `localStorage`. Instead, `extractProjectAssets()` inspects both root and macro nodes and records an explicit `ProjectAssetReference` with status:
- **`external`:** External URL recorded; warns that reproducibility depends on network availability.
- **`metadata-only`:** Local filename preserved without binary payload; warns user to re-load the file for playback.
- **`missing`:** No file assigned to the `audioFile` node.

---

## 5. Legacy User Preset Migration

`migrateLegacyPresetToProject()` upgrades legacy `reverb_user_presets` entries (`{ id, name, nodes, edges }` lacking `schemaVersion`) into `CandlesProject` v1, automatically collecting any referenced macros from the active macro library and emitting explicit migration warnings for any unresolvable macro references.

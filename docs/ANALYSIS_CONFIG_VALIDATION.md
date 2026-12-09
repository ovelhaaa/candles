# Centralized Analysis Configuration Validation & Memory Budget Policy

**Milestone:** M1.3.1 (M1.3.1-G & M1.3.1-H)  
**Implementation:** `src/dsp/analysis/validation/configValidator.ts`, `src/dsp/graph/normalizeGraph.ts`, `src/project/projectFormat.ts`

---

## 1. Single Normative Validator (`validateAnalysisConfig`)

All execution and persistence boundaries — `runAcousticAnalysisOnNormalizedGraph`, `renderNormalizedGraphOffline`, `AcousticAnalysisClient.run`, `analysisWorker.ts`, and `deserializeProject` — validate `AnalysisConfig` through the single centralized validator before allocating audio buffers or spawning workers.

### Validated Domains
- **Sample Rate:** Allowed discrete rates `{ 22050, 44100, 48000, 88200, 96000, 192000 }` Hz.
- **Duration:** Finite number in `[0.01, 120]` seconds.
- **Block Size:** Power of 2 in `[32, 4096]`.
- **Channel Mode:** `'left' | 'right' | 'dual-mono' | 'stereo-matrix'`.
- **Limiter Mode:** `'off' | 'on' | 'preset'`.
- **Memory Profile:** `'flexible' | 'compact'`.
- **Excitation:** Valid `ExcitationKind`, finite positive amplitude in `(0, 10]`, finite frequencies within Nyquist, positive `activeDurationSec`, non-negative fade durations, finite seed.
- **Adaptive Capture:** `initialDurationSec <= maxDurationSec`, valid `minObservationSec`, negative `residualEnergyDbThreshold`, positive `windowSec`.
- **Spectral Settings:** Valid `spectralMode`, `0 <= startSec < endSec <= durationSec` for `'region'`, power-of-2 `maxGlobalFftSize` (capped at $2^{22}$), valid `spectrogramChannel`, power-of-2 `stftFftSize` (`[256, 16384]`), `0 < stftHopSize <= stftFftSize`.
- **Reserved Keys:** Rejects `__proto__`, `constructor`, and `prototype` keys anywhere in untrusted JSON payloads.

---

## 2. Conservative Combined RAM Budget Cap (512 MB)

`estimateAnalysisMemoryBudget(config)` estimates combined peak allocation across:
- Primary stereo buffers (`Float32Array`) + 4-channel transfer matrix when `channelMode === 'stereo-matrix'`
- Excitation input buffers
- Schroeder reverse-integration `Float64Array` working buffers
- Global FFT real/imaginary `Float64Array` buffers (sized to full-IR or `maxGlobalFftSize`)
- Octave-band temporary filtered buffers and STFT spectrogram matrix

Any configuration whose conservative estimate exceeds **512 MB** (`536,870,912` bytes) is rejected before allocation with an explicit error message.

---

## 3. Macro Expansion DoS Guardrails (M1.3.1-H)

Non-recursive macro DAGs can grow exponentially in $O(k^d)$ nodes without containing any cycle (classic "billion laughs" macro DAG bomb).

Candles prevents DoS at both normalization and project-import time:
1. **Pre-expansion memoized $O(V + E)$ projection (`estimateMacroExpansionCost`):** Computes exact expanded node/edge/instance counts and nesting depth without allocating expanded nodes. Rejects bombs in $< 5\text{ ms}$ before any allocation.
2. **Incremental during-expansion budget (`DEFAULT_MACRO_EXPANSION_BUDGET`):** Enforces caps on `maxExpandedNodes (4096)`, `maxExpandedEdges (8192)`, `maxMacroInstances (1024)`, `maxDepth (16)`, and `maxWorkUnits (50000)`.
3. **Atomic project import:** `deserializeProject` runs cost projection, reserved-key checks, deep snapshot validation, and full `normalizeDspGraph()` validation BEFORE mutating the active editor store — preserving open user state intact on any error.

# Candles Reference Fixture Format (`v1.1.0`)

## 1. Binary PCM Encoding (`IEEE_754_FLOAT32_LE_PLANAR`)

All 14 reference fixtures in `reference/signature/v1.1/fixtures/` store **complete, integral stereo input and output audio streams** as raw binary IEEE-754 32-bit little-endian planar PCM (`.f32`), replacing M3.5 v1's sparse 32-sample preview arrays as the authoritative native-port vector format.

### Byte Layout

For a fixture with $N$ stereo sample frames (`totalSamples`):

- **Bytes `[0, 4N - 1]`**: Left channel samples `L[0], L[1], ..., L[N - 1]` as IEEE-754 `float32` little-endian.
- **Bytes `[4N, 8N - 1]`**: Right channel samples `R[0], R[1], ..., R[N - 1]` as IEEE-754 `float32` little-endian.
- **Exact file size**: `byteLength === N * 2 * 4` bytes.
- **Integral Cryptographic Hash**: Every `.in.f32` and `.out.f32` file is hashed end-to-end with FIPS 180-4 SHA-256 (64 lowercase hex characters), completely distinct from the legacy 16-hex-character `legacySparseDigestHex` retained only for M3.5 v1 traceability.
- **Optional Audition Export**: `encodeStereoFloat32Wav()` in `src/dsp/reference/pcmComparator.ts` converts any planar `.f32` pair into standard IEEE Float32 stereo WAV for human inspection without duplicating repository storage.

### Minimal C++17 Reader Example

```cpp
struct StereoBuffer {
  std::vector<float> L;
  std::vector<float> R;
};

StereoBuffer loadPlanarF32LE(const std::filesystem::path& path, size_t totalSamples) {
  std::ifstream in(path, std::ios::binary);
  StereoBuffer buf{std::vector<float>(totalSamples), std::vector<float>(totalSamples)};
  in.read(reinterpret_cast<char*>(buf.L.data()), static_cast<std::streamsize>(totalSamples * sizeof(float)));
  in.read(reinterpret_cast<char*>(buf.R.data()), static_cast<std::streamsize>(totalSamples * sizeof(float)));
  return buf; // assumes little-endian host (x86_64, ARM64, Cortex-M7)
}
```

---

## 2. Metadata & Event Timeline Schema (`fixtures/Fxx.meta.json`)

Each fixture pairs `Fxx.in.f32` and `Fxx.out.f32` with a JSON sidecar `Fxx.meta.json`:

| Field | Description |
| --- | --- |
| `id` | Stable fixture identifier (`F01_silence` .. `F14_long_stress`) |
| `tier` | Execution tier: `'fast'` (13 fixtures for PR/commit CI) or `'extended'` (`F14_long_stress`, 2 s) |
| `sampleRate`, `blockSize` | Fixed reference execution parameters (`48000 Hz`, `128 frames`) |
| `totalSamples` | Exact stereo frame count $N$ |
| `inputPcmFile`, `outputPcmFile` | Package-relative paths to planar `.f32` files |
| `inputPcmSha256`, `outputPcmSha256` | Full 64-hex SHA-256 of the entire binary `.f32` stream |
| `legacySparseDigestHex` | Legacy M3.5 v1 sparse digest (non-authoritative traceability field) |
| `events[]` | Ordered runtime event timeline applied deterministically at exact sample boundaries |
| `traceFile`, `traceCheckpointCount` | Associated real `CausalExecutor` trace file (`traces/Fxx.trace.json`) if applicable |
| `summary` | `onsetSampleIndex`, `peakL`, `peakR`, `rmsL`, `rmsR`, `nonFiniteCount`, `faultCount`, `recoveryCount` |

### Event Timeline Entry Format

Every dynamic fixture (`F10`, `F11`, `F12`, `F13`) declares explicit sample-accurate events:

```json
{
  "atSample": 4096,
  "type": "param",
  "nodeId": "fdn",
  "param": "rt60Sec",
  "requestedValue": 6.0,
  "expectedStatus": "HOT_UPDATE",
  "actualStatus": "HOT_UPDATE"
}
```

Supported `type` values:
- `"param"`: Calls `executor.updateParameter(nodeId, param, requestedValue, { allowSynchronousResize: false })` at the exact block boundary `atSample`.
- `"reset"`: Calls `executor.reset()` at `atSample`, clearing all delay buffers and filter states while restoring oscillator phases and PRNG seeds identically to `prepare()`.

---

## 3. Complete 14-Fixture Catalog (`reference/signature/v1.1/`)

All 14 fixtures execute at `48000 Hz`, `blockSize = 128`, `limiterEnabled = false`, and pass with `0` non-finite samples, `0` faults, and `0` recoveries (`reports/m3_5_2_pcm_fixture_validation.json`):

| Fixture ID | Tier | Samples | Duration (s) | Events | Trace Checkpoints | Onset (smp) | Peak L | Peak R |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `F01_silence` | fast | 8,192 | 0.1707 | 0 | 0 | `null` | 0.000000 | 0.000000 |
| `F02_left_impulse` | fast | 16,384 | 0.3413 | 0 | 0 | 467 | 0.047714 | 0.044434 |
| `F03_right_impulse` | fast | 16,384 | 0.3413 | 0 | 0 | 467 | 0.077445 | 0.054509 |
| `F04_center_impulse` | fast | 24,000 | 0.5000 | 0 | 25 | 467 | 0.086013 | 0.060709 |
| `F05_antiphase_impulse` | fast | 16,384 | 0.3413 | 0 | 0 | 467 | 0.105937 | 0.080967 |
| `F06_noise_burst` | fast | 24,000 | 0.5000 | 0 | 0 | 467 | 0.671084 | 0.630986 |
| `F07_multitone` | fast | 24,000 | 0.5000 | 0 | 0 | 468 | 0.360227 | 0.326960 |
| `F08_sustained_sine` | fast | 24,000 | 0.5000 | 0 | 0 | 468 | 0.600876 | 0.544089 |
| `F09_stereo_independent` | fast | 24,000 | 0.5000 | 0 | 0 | 468 | 0.826066 | 0.473800 |
| `F10_decay_automation` | fast | 24,000 | 0.5000 | 2 | 13 | 467 | 0.499376 | 0.428283 |
| `F11_modulation_automation` | fast | 24,000 | 0.5000 | 3 | 13 | 468 | 0.832967 | 0.483552 |
| `F12_reset_reproducibility` | fast | 16,384 | 0.3413 | 1 | 9 | 467 | 0.086013 | 0.060709 |
| `F13_freeze_transition` | fast | 32,768 | 0.6827 | 2 | 12 | 467 | 0.702663 | 0.621719 |
| `F14_long_stress` | extended | 96,000 | 2.0000 | 0 | 0 | 467 | 0.740606 | 0.661506 |

Notice that `F02..F06`, `F10`, `F12..F14` exhibit an exact onset at **sample 467** (the shortest FDN line delay `m_0 = 467` samples, since input/output Schroeder all-pass stages have direct feedthrough `-g_k` and `PRE_ABSORPTION_TAP` extracts directly from the FDN delay outputs). Any off-by-one indexing bug in a native port shifts `onsetSampleIndex` immediately and fails parity with zero auto-alignment!

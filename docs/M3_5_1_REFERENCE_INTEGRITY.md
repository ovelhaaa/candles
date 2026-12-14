# M3.5.1 — Reference integrity hotfix

This is a narrowly scoped qualification fix, not a new DSP release. The historical presets, executor audio processing, frozen baselines and checked-in reference package are unchanged.

## Changes
- The baseline gate accepts the legacy verifier's `summary.regressionCount` and rejects negative/impossible counts. The actual read-only verification still determines the result.
- M3.5 sustained-tone analysis uses (signal, tone frequency, sample rate) in the correct order; invalid frequencies are rejected. The analysis now captures 2^20 samples after a settling interval (0.0458 Hz/bin at 48 kHz). Its Blackman-Harris carrier exclusion is ±4 bins; closer components remain unresolved and this metric is not total modulation energy. A very weak carrier produces an unavailable ratio in the M3.5 helper.
- Package validation now round-trips JSON, checks existing manifest digests, recompiles the serialized graph, checks all A/B/C/D matrices and all fourteen fixture records, and rejects corrupted records. This is not yet an independent disk-package importer or full PCM parity test.
- The existing equal-decay experiment file is retained for compatibility but its report identifies the comparison as same nominal decay, not measured-decay matched.

## Evidence status
Previously committed reports remain historical. Sideband ratios produced before this fix by the reversed argument call are invalid; rerun the experiments in CI to obtain corrected measurements. No generated reports or golden references are manually rewritten here.

## Remaining prerequisites before freezing a C++ port reference
- Capture actual internal executor state at the full-graph fixture checkpoints; the current separate tank model is auxiliary, not an executor trace.
- Export full input/output Float32 PCM, SHA-256 file hashes, complete sample-accurate event records (including reset and accepted/rejected updates), and verify a fresh import of the individual files. The current output digests are sparse and quantized.
- Derive LTV empirical qualification from matched stress evidence, not a hardcoded flag. Qualify stored internal energy and parameter acceptance, including the sixteen rejected updates in the rapid-automation test.
- Implement measured bandwise decay matching and multi-phase listening/measurement where needed.
- Keep human listening and silicon timing explicitly pending.

Changes are confined to qualification and measurement; do not infer a new acoustic result from this document. Run the full CI, including browser qualification and consolidation, before merging.

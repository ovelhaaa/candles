# Milestone M3 Plan — Advanced Algorithmic Reverb Primitives

With Milestone M2.3 complete, Candles now possesses a qualified, bit-exact, real-time dual-engine causal DSP platform (`Graph IR v2`, deterministic topological scheduler, non-allocating `AudioWorklet`, Acoustic Validation Lab, frozen legacy & causal baselines, and explicit project migration). Milestone M3 will build directly on this foundation to introduce advanced algorithmic reverberation primitives.

---

## Architectural Prerequisites Completed in M2

- **Explicit State-Split Lowering**: Every new delay-bearing or feedback-bearing primitive registers an explicit `NodeTemporalContract` (read/write split, minimum delay, direct-feedthrough dependency per input port).
- **Preflight Memory Accounting**: Every new primitive declares exact typed-array ring-buffer and filter-state requirements before allocation.
- **Frozen Baselines**: Legacy (`m1_3_1`) and Causal (`m2_3_causal`) baselines ensure M3 additions never regress existing patches.
- **Acoustic Validation Lab**: New primitives can be immediately characterized by EDT/T20/T30, octave-band RT60, NED / mixing time, IACC, stereo 2×2 transfer matrices, and Audible A/B comparison.

---

## Planned M3 Primitives & Capabilities

1. **Allpass Diffuser Bank & Modulated Allpass Lattice (`diffuser4`, `modAllpass`)**:
   - Cascaded Schroeder/Dattorro allpass sections with optional quadrature LFO delay modulation for rapid echo-density build-up without metallic ringing.
2. **Frequency-Dependent FDN Absorption & Velvet/Hadamard/Householder Scattering Matrices**:
   - First-order shelving and biquad absorption filters embedded per FDN delay branch for physically grounded frequency-dependent $T_{60}(f)$ control (crossover low/mid/high decay targets).
   - Unitary Householder, Hadamard, and parametric orthogonal mixing matrix presets with explicit passivity verification ($\|A\|_2 \le 1$).
3. **Structured Early Reflections Engine (`earlyReflections`)**:
   - Image-source / tap-schedule early reflection generator with stereo decorrelation, distance air-absorption filtering, and pre-delay alignment.
4. **Pitch-Shifted & Granular Diffusion Primitives (Next-Generation Shimmer)**:
   - Window-aligned dual/quad-head pitch shifter with feedback-safe smoothing and anti-aliasing lowpass filtering.
5. **Non-Linear Tank Saturation & Soft-Clipping Primitives**:
   - Oversampled or band-limited soft saturation modules with explicit `NONLINEAR` system-classification tagging in the Acoustic Lab.
6. **C++ / Native Export Preparation (M4 Horizon)**:
   - Because Graph IR v2 already separates state ownership, explicit slot layouts, routing descriptors, and deterministic operation order, every M3 primitive will be authored with a clean, allocation-free per-sample kernel ready for future C++ / AudioPlugin code generation.

# Stereo Diffusion & Orthogonal Rotation (`stereoRotate`)

## 1. Orthogonal Givens Stereo Rotation

`stereoRotate` is a zero-delay, strictly energy-preserving 2×2 orthogonal Givens rotation primitive (`causal_topological_v1`, `LTI`):
$$\begin{bmatrix} y_L[n] \\ y_R[n] \end{bmatrix} = \begin{bmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{bmatrix} \begin{bmatrix} x_L[n] \\ x_R[n] \end{bmatrix}, \qquad y_L[n]^2 + y_R[n]^2 = x_L[n]^2 + x_R[n]^2.$$

Because the rotation matrix is orthogonal ($R(\theta)^T R(\theta) = I_2$), interleaving `stereoRotate` stages between decorrelated L/R all-pass banks cross-couples left and right echo densities without adding gain boost, spectral tilt, or instability.

- **Port contract**: Single stereo input handle `in`, single stereo output handle `out`.
- **Direct feedthrough**: Always `true` (memoryless orthogonal mix); requires explicit delay when used inside a feedback loop.
- **Verification**: Both mathematical helper tests and runtime `CandlesCausalExecutor` tests (`tests/diffusion/stereo.test.ts`) confirm exact stereo energy conservation to float32 precision across all angles.

---

## 2. Six Stereo Diffusion Architectures × Five Input Signals (Measured Matrix)

`scripts/experiment-diffusion.ts` (`reports/m3_1_diffusion_experiments.json`, `stereoMatrix6x5`, 48 kHz) qualifies six stereo diffusion architectures across five canonical inputs: **Mono** $(L=R)$, **Left-Only** $(L=1, R=0)$, **Right-Only** $(L=0, R=1)$, **Anti-Phase** $(L=1, R=-1)$, and **Independent Stereo**.

### Summary on Mono Input ($L = R = \delta[n]$)

| Architecture | Energy Ratio | L/R Balance (dB) | Early IACC | Late IACC | Mono-Sum Retention | Mono-Sum Drop (dB) |
|---|---:|---:|---:|---:|---:|---:|
| `dualMono` (identical L/R) | 1.0000 | 0.00 | 1.0000 | 1.0000 | 1.0000 | 0.000 |
| `distinctGains` (L/R gain offset) | 1.0000 | 0.00 | 0.9889 | 0.9868 | 0.9941 | -0.026 |
| `distinctDelays` (coprime L/R delays) | 1.0000 | 0.00 | 0.0570 | 0.0718 | 0.5119 | -2.908 |
| `independentMod` (quadrature LTV) | 0.5932 | +0.07 | 0.1072 | 0.0742 | 0.5502 | -2.595 |
| `crossDiffusion` (cross-coupled mix) | 1.0000 | -1.19 | 0.1102 | 0.1980 | 0.5586 | -2.529 |
| `orthogonalRotation` (interleaved Givens) | 1.0000 | -0.73 | 0.1823 | 0.2313 | 0.5931 | -2.269 |

### Summary on Left-Only Input ($L = \delta[n], R = 0$) & Anti-Phase Input ($L = -R$)

| Architecture | L→R Crosstalk (dB) on Left-Only | Mono Drop (dB) on Anti-Phase |
|---|---:|---:|
| `dualMono` | -180.0 (zero spread) | -120.0 (full cancellation) |
| `distinctGains` | -180.0 (zero spread) | -22.319 (severe cancellation) |
| `distinctDelays` | -180.0 (no cross-bleed) | -3.115 (mono-safe) |
| `independentMod` | -177.8 (no cross-bleed) | -3.470 (mono-safe) |
| `crossDiffusion` | -6.147 (stereo bloom) | -3.552 (mono-safe) |
| `orthogonalRotation` | -2.588 (balanced stereo bloom) | -3.905 (mono-safe) |

---

## 3. Practical Engineering Takeaways

1. **Gain offsets alone (`distinctGains`) do NOT decorrelate stereo**: `lateIacc = 0.9868` on mono input and `-22.3 dB` cancellation on anti-phase input.
2. **Distinct prime delays (`distinctDelays`)** immediately collapse `lateIacc` from `1.000` to `0.0718` with ideal ~`-3 dB` uncorrelated mono-sum behavior and zero cross-channel bleed (useful when preserving strict L/R panning).
3. **Orthogonal rotation (`orthogonalRotation`)** achieves true single-sided stereo bloom (`-2.59 dB` L→R crosstalk on a hard-panned left impulse) while preserving exact total stereo energy (`1.0000`) and safe mono compatibility (`-2.27 dB` on mono, `-3.91 dB` on anti-phase).

The experimental preset **`Stereo Bloom`** (`reports/m3_1_presets_matrix.json`) combines two decorrelated causal `diffuserBank` blocks with interleaved `stereoRotate` nodes, achieving guarded mixing time `22.5 ms`, `meanLateNed = 0.9974`, `lateIacc = 0.0488`, and `monoSumDrop = -2.884 dB` in `30,888 B` of delay RAM at 48 kHz.

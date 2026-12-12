/**
 * Structural & Causal Graph Validator — M1.1
 *
 * Validates normalized DspGraph structures and distinguishes:
 * - ERROR: structural corruption preventing reliable execution
 * - WARNING: risks, causality hazards, or non-guaranteed stability
 * - INFO: legacy migrations or informational notes
 *
 * Causality vs Stability:
 * - A cycle with zero causal delay (or only direct-feedthrough nodes such as
 *   allpass with g != 0, filters, mixers, matrices, or bypassed delays) is an
 *   algebraic loop hazard.
 * - A cycle containing an active causal delay node (delay, modDelay, comb,
 *   non-zero multitap) is causally realizable, NOT automatically energetically
 *   stable (stability depends on loop gain, matrix spectral radius, and damping).
 */

import {
  PRIMITIVE_SPECS,
  isDspNodeType,
  nodeBreaksAlgebraicCycle,
} from '../contract/primitives';
import { DspDiagnostic, DspGraph, DspNode } from '../contract/types';
import { compileSafeMathExpression } from '../math/safeExpression';

export interface CycleAnalysisResult {
  /** Edges participating in at least one cycle lacking an active causal delay */
  zeroDelayEdges: string[];
  /** Edges participating ONLY in cycles containing an active causal delay (causality only, not stability!) */
  causalFeedbackEdges: string[];
  /** Backwards-compatible alias for UI edge coloring */
  validFeedbackEdges: string[];
}

export function analyzeDspCycles(graph: DspGraph): CycleAnalysisResult {
  const zeroDelayEdges = new Set<string>();
  const causalFeedbackEdges = new Set<string>();

  const nodeMap = new Map<string, DspNode>();
  const adj = new Map<string, { target: string; edgeId: string }[]>();

  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    adj.set(node.id, []);
  }

  for (const edge of graph.edges) {
    if (!nodeMap.has(edge.sourceNodeId) || !nodeMap.has(edge.targetNodeId)) continue;
    adj.get(edge.sourceNodeId)!.push({ target: edge.targetNodeId, edgeId: edge.id });
  }

  // Enumerate cycles via DFS with recursion stack
  const visited = new Set<string>();
  const onStack = new Set<string>();
  const stackNodes: string[] = [];
  const stackEdges: string[] = [];

  function recordCycle(targetId: string, closingEdgeId: string) {
    const startIdx = stackNodes.indexOf(targetId);
    if (startIdx === -1) return;

    const cycleNodeIds = stackNodes.slice(startIdx);
    const cycleEdgeIds = [...stackEdges.slice(startIdx), closingEdgeId];

    let hasActiveCausalDelay = false;
    for (const cid of cycleNodeIds) {
      const n = nodeMap.get(cid);
      if (n && nodeBreaksAlgebraicCycle(n.type, n.parameters, n.bypassed)) {
        hasActiveCausalDelay = true;
        break;
      }
    }

    for (const eid of cycleEdgeIds) {
      if (hasActiveCausalDelay) {
        causalFeedbackEdges.add(eid);
      } else {
        zeroDelayEdges.add(eid);
      }
    }
  }

  function dfs(nodeId: string) {
    visited.add(nodeId);
    onStack.add(nodeId);
    stackNodes.push(nodeId);

    const neighbors = adj.get(nodeId) || [];
    for (const { target, edgeId } of neighbors) {
      if (target === nodeId) {
        // Direct self-loop
        const n = nodeMap.get(nodeId);
        if (n && nodeBreaksAlgebraicCycle(n.type, n.parameters, n.bypassed)) {
          causalFeedbackEdges.add(edgeId);
        } else {
          zeroDelayEdges.add(edgeId);
        }
        continue;
      }
      if (onStack.has(target)) {
        recordCycle(target, edgeId);
      } else if (!visited.has(target)) {
        stackEdges.push(edgeId);
        dfs(target);
        stackEdges.pop();
      }
    }

    stackNodes.pop();
    onStack.delete(nodeId);
  }

  for (const node of graph.nodes) {
    if (!visited.has(node.id)) {
      dfs(node.id);
    }
  }

  // If an edge is in BOTH a zero-delay cycle and a causal cycle, zero-delay wins (stricter)
  for (const eid of zeroDelayEdges) {
    causalFeedbackEdges.delete(eid);
  }

  const zeroArr = Array.from(zeroDelayEdges);
  const causalArr = Array.from(causalFeedbackEdges);
  return {
    zeroDelayEdges: zeroArr,
    causalFeedbackEdges: causalArr,
    validFeedbackEdges: causalArr,
  };
}

export function validateDspGraph(graph: DspGraph): {
  diagnostics: DspDiagnostic[];
  cycles: CycleAnalysisResult;
} {
  const diagnostics: DspDiagnostic[] = [];
  const nodeMap = new Map<string, DspNode>();
  const edgeIds = new Set<string>();

  for (const node of graph.nodes) {
    if (!node.id || typeof node.id !== 'string') {
      diagnostics.push({
        code: 'INVALID_NODE_ID',
        severity: 'ERROR',
        message: 'Node has missing or non-string identifier.',
      });
      continue;
    }

    if (nodeMap.has(node.id)) {
      diagnostics.push({
        code: 'DUPLICATE_NODE_ID',
        severity: 'ERROR',
        nodeId: node.id,
        message: `Duplicate node identifier '${node.id}'.`,
      });
      continue;
    }

    if (!isDspNodeType(node.type)) {
      diagnostics.push({
        code: 'UNKNOWN_NODE_TYPE',
        severity: 'ERROR',
        nodeId: node.id,
        message: `Unknown DSP node type '${String(node.type)}'.`,
      });
      continue;
    }

    nodeMap.set(node.id, node);
    const spec = PRIMITIVE_SPECS[node.type];

    // Validate parameters
    for (const [paramName, paramVal] of Object.entries(node.parameters)) {
      const paramSpec = spec.params[paramName];
      if (!paramSpec) {
        diagnostics.push({
          code: 'UNKNOWN_PARAMETER',
          severity: 'WARNING',
          nodeId: node.id,
          paramName,
          message: `Unknown parameter '${paramName}' on node '${node.id}' (${node.type}).`,
        });
        continue;
      }

      if (paramSpec.kind === 'scalar') {
        if (paramVal.kind !== 'scalar' || typeof paramVal.value !== 'number' || !Number.isFinite(paramVal.value)) {
          diagnostics.push({
            code: 'INVALID_PARAMETER_VALUE',
            severity: 'ERROR',
            nodeId: node.id,
            paramName,
            message: `Parameter '${paramName}' on '${node.id}' must be a finite number.`,
          });
        }
      } else if (paramSpec.kind === 'matrix') {
        if (paramVal.kind !== 'matrix') {
          diagnostics.push({
            code: 'INVALID_MATRIX',
            severity: 'ERROR',
            nodeId: node.id,
            paramName,
            message: `Matrix parameter '${paramName}' on '${node.id}' has wrong kind.`,
          });
        } else if (paramSpec.allowRectangular) {
          const m = paramVal.value;
          if (!Array.isArray(m)) {
            diagnostics.push({
              code: 'INVALID_MATRIX_DIMENSIONS',
              severity: 'ERROR',
              nodeId: node.id,
              paramName,
              message: `Rectangular matrix '${paramName}' on '${node.id}' must be a 2D array.`,
            });
          } else if (m.length === 0) {
            if (!paramSpec.allowEmpty) {
              diagnostics.push({
                code: 'INVALID_MATRIX_DIMENSIONS',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Rectangular matrix '${paramName}' on '${node.id}' cannot be empty.`,
              });
            }
          } else {
            const cols = Array.isArray(m[0]) ? m[0].length : 0;
            let dimOk = m.length >= 1 && m.length <= 16 && cols >= 1 && cols <= 16;
            let finiteOk = true;
            for (let r = 0; r < m.length; r++) {
              if (!Array.isArray(m[r]) || m[r].length !== cols) {
                dimOk = false;
                break;
              }
              for (let c = 0; c < cols; c++) {
                if (typeof m[r][c] !== 'number' || !Number.isFinite(m[r][c])) {
                  finiteOk = false;
                }
              }
            }
            if (!dimOk) {
              diagnostics.push({
                code: 'INVALID_MATRIX_DIMENSIONS',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Rectangular matrix '${paramName}' on '${node.id}' has inconsistent or out-of-bounds dimensions (${m.length}x${cols}).`,
              });
            }
            if (!finiteOk) {
              diagnostics.push({
                code: 'NON_FINITE_MATRIX_ENTRY',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Matrix '${paramName}' on '${node.id}' contains non-finite (NaN/Infinity) coefficients.`,
              });
            }
          }
        } else {
          const expectedSize = paramSpec.size;
          const m = paramVal.value;
          if (!Array.isArray(m) || m.length !== expectedSize) {
            diagnostics.push({
              code: 'INVALID_MATRIX_DIMENSIONS',
              severity: 'ERROR',
              nodeId: node.id,
              paramName,
              message: `Matrix '${paramName}' on '${node.id}' must have ${expectedSize} rows, got ${Array.isArray(m) ? m.length : 'non-array'}.`,
            });
          } else {
            let dimOk = true;
            let finiteOk = true;
            for (let r = 0; r < expectedSize; r++) {
              if (!Array.isArray(m[r]) || m[r].length !== expectedSize) {
                dimOk = false;
                break;
              }
              for (let c = 0; c < expectedSize; c++) {
                if (typeof m[r][c] !== 'number' || !Number.isFinite(m[r][c])) {
                  finiteOk = false;
                }
              }
            }
            if (!dimOk) {
              diagnostics.push({
                code: 'INVALID_MATRIX_DIMENSIONS',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Matrix '${paramName}' on '${node.id}' must be ${expectedSize}x${expectedSize}.`,
              });
            }
            if (!finiteOk) {
              diagnostics.push({
                code: 'NON_FINITE_MATRIX_ENTRY',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Matrix '${paramName}' on '${node.id}' contains non-finite (NaN/Infinity) coefficients.`,
              });
            }
          }
        }
      } else if (paramSpec.kind === 'number_array') {
        if (paramVal.kind !== 'number_array' || !Array.isArray(paramVal.value)) {
          diagnostics.push({
            code: 'INVALID_PARAMETER_VALUE',
            severity: 'ERROR',
            nodeId: node.id,
            paramName,
            message: `Array parameter '${paramName}' on '${node.id}' must be a numeric array.`,
          });
        } else if (paramVal.value.length === 0) {
          if (!paramSpec.allowEmpty) {
            diagnostics.push({
              code: 'INVALID_PARAMETER_VALUE',
              severity: 'ERROR',
              nodeId: node.id,
              paramName,
              message: `Array parameter '${paramName}' on '${node.id}' cannot be empty.`,
            });
          }
        } else {
          for (let idx = 0; idx < paramVal.value.length; idx++) {
            const v = paramVal.value[idx];
            if (typeof v !== 'number' || !Number.isFinite(v)) {
              diagnostics.push({
                code: 'INVALID_PARAMETER_VALUE',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Array parameter '${paramName}' on '${node.id}' contains non-finite value at index ${idx}.`,
              });
              break;
            }
            if (paramSpec.min !== undefined && v < paramSpec.min) {
              diagnostics.push({
                code: 'INVALID_PARAMETER_VALUE',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Array parameter '${paramName}[${idx}]' (${v}) on '${node.id}' is below minimum ${paramSpec.min}.`,
              });
              break;
            }
            if (paramSpec.max !== undefined && v > paramSpec.max) {
              diagnostics.push({
                code: 'INVALID_PARAMETER_VALUE',
                severity: 'ERROR',
                nodeId: node.id,
                paramName,
                message: `Array parameter '${paramName}[${idx}]' (${v}) on '${node.id}' exceeds maximum ${paramSpec.max}.`,
              });
              break;
            }
          }
        }
      } else if (paramSpec.kind === 'expression') {
        if (paramVal.kind !== 'expression' || typeof paramVal.value !== 'string') {
          diagnostics.push({
            code: 'INVALID_EXPRESSION',
            severity: 'ERROR',
            nodeId: node.id,
            paramName,
            message: `Expression parameter '${paramName}' on '${node.id}' must be a string.`,
          });
        } else {
          const compiled = compileSafeMathExpression(paramVal.value);
          if ('error' in compiled) {
            diagnostics.push({
              code: 'UNSAFE_OR_INVALID_EXPRESSION',
              severity: 'ERROR',
              nodeId: node.id,
              paramName,
              message: `Math expression on '${node.id}' rejected: ${compiled.error}`,
            });
          }
        }
      }
    }

    // M3.3.0-A & M3.3.0-B: Strict dimension & custom-payload verification for stereoFdn (zero silent fallback)
    if (node.type === 'stereoFdn') {
      const dimParam = node.parameters.dimension;
      const rawDim = dimParam && dimParam.kind === 'scalar' && Number.isFinite(dimParam.value) ? Math.round(dimParam.value) : 4;
      const expectedN = rawDim <= 2 ? 2 : rawDim >= 8 ? 8 : 4;
      const matFam = node.parameters.matrixFamily?.kind === 'scalar' ? Math.round(node.parameters.matrixFamily.value) : 4;
      const injFam = node.parameters.injectionFamily?.kind === 'scalar' ? Math.round(node.parameters.injectionFamily.value) : 0;
      const extFam = node.parameters.extractionFamily?.kind === 'scalar' ? Math.round(node.parameters.extractionFamily.value) : 1;

      const customDelays = node.parameters.customDelaysMs;
      if (customDelays && customDelays.kind === 'number_array' && customDelays.value.length > 0) {
        if (customDelays.value.length !== expectedN) {
          diagnostics.push({
            code: 'INVALID_PARAMETER_VALUE',
            severity: 'ERROR',
            nodeId: node.id,
            paramName: 'customDelaysMs',
            message: `stereoFdn '${node.id}' customDelaysMs length (${customDelays.value.length}) must match dimension N=${expectedN}.`,
          });
        }
      }

      const checkStereoFdnMat = (
        key: 'matrixA' | 'matrixB' | 'matrixC' | 'matrixD',
        expRows: number,
        expCols: number,
        requiredWhenCustom: boolean,
      ) => {
        const p = node.parameters[key];
        if (!p || p.kind !== 'matrix') {
          if (requiredWhenCustom) {
            diagnostics.push({
              code: 'INVALID_MATRIX_DIMENSIONS',
              severity: 'ERROR',
              nodeId: node.id,
              paramName: key,
              message: `stereoFdn '${node.id}' requires explicit ${expRows}x${expCols} ${key} when custom family is selected.`,
            });
          }
          return;
        }
        const m = p.value;
        if (m.length === 0) {
          if (requiredWhenCustom) {
            diagnostics.push({
              code: 'INVALID_MATRIX_DIMENSIONS',
              severity: 'ERROR',
              nodeId: node.id,
              paramName: key,
              message: `stereoFdn '${node.id}' requires non-empty ${expRows}x${expCols} ${key} when custom family is selected.`,
            });
          }
          return;
        }
        const cols = Array.isArray(m[0]) ? m[0].length : 0;
        if (m.length !== expRows || cols !== expCols) {
          diagnostics.push({
            code: 'INVALID_MATRIX_DIMENSIONS',
            severity: 'ERROR',
            nodeId: node.id,
            paramName: key,
            message: `stereoFdn '${node.id}' ${key} dimensions (${m.length}x${cols}) do not match required ${expRows}x${expCols} for N=${expectedN}.`,
          });
        }
      };

      checkStereoFdnMat('matrixA', expectedN, expectedN, matFam === 9);
      checkStereoFdnMat('matrixB', expectedN, 2, injFam === 5);
      checkStereoFdnMat('matrixC', 2, expectedN, extFam === 6);
      checkStereoFdnMat('matrixD', 2, 2, false);
    }
  }

  // Validate edges
  for (const edge of graph.edges) {
    if (!edge.id || typeof edge.id !== 'string') {
      diagnostics.push({
        code: 'INVALID_EDGE_ID',
        severity: 'ERROR',
        message: 'Edge has missing or invalid identifier.',
      });
    } else if (edgeIds.has(edge.id)) {
      diagnostics.push({
        code: 'DUPLICATE_EDGE_ID',
        severity: 'WARNING',
        edgeId: edge.id,
        message: `Duplicate edge identifier '${edge.id}'.`,
      });
    } else {
      edgeIds.add(edge.id);
    }

    const srcNode = nodeMap.get(edge.sourceNodeId);
    const dstNode = nodeMap.get(edge.targetNodeId);

    if (!srcNode) {
      diagnostics.push({
        code: 'MISSING_SOURCE_NODE',
        severity: 'ERROR',
        edgeId: edge.id,
        nodeId: edge.sourceNodeId,
        message: `Edge '${edge.id}' references non-existent source node '${edge.sourceNodeId}'.`,
      });
    }
    if (!dstNode) {
      diagnostics.push({
        code: 'MISSING_TARGET_NODE',
        severity: 'ERROR',
        edgeId: edge.id,
        nodeId: edge.targetNodeId,
        message: `Edge '${edge.id}' references non-existent target node '${edge.targetNodeId}'.`,
      });
    }
    if (!srcNode || !dstNode) continue;

    const srcPort = srcNode.outputs.find((p) => p.id === edge.sourcePortId);
    if (!srcPort) {
      diagnostics.push({
        code: 'UNKNOWN_SOURCE_PORT',
        severity: 'ERROR',
        edgeId: edge.id,
        nodeId: srcNode.id,
        portId: edge.sourcePortId,
        message: `Source port '${edge.sourcePortId}' does not exist on node '${srcNode.id}' (${srcNode.type}).`,
      });
    }

    const dstPort = dstNode.inputs.find((p) => p.id === edge.targetPortId);
    if (!dstPort) {
      diagnostics.push({
        code: 'UNKNOWN_TARGET_PORT',
        severity: 'ERROR',
        edgeId: edge.id,
        nodeId: dstNode.id,
        portId: edge.targetPortId,
        message: `Target port '${edge.targetPortId}' does not exist on node '${dstNode.id}' (${dstNode.type}).`,
      });
    }
  }

  // Analyze cycles (causality vs stability)
  const cycles = analyzeDspCycles(graph);
  if (cycles.zeroDelayEdges.length > 0) {
    diagnostics.push({
      code: 'ALGEBRAIC_LOOP_WARNING',
      severity: 'WARNING',
      message:
        `Feedback cycle without an active causal delay detected (${cycles.zeroDelayEdges.length} edge(s)). ` +
        'All-pass filters (g != 0), filters, mixers, matrices, and bypassed delays have direct feedthrough. ' +
        'The legacy M1.1 runtime implicitly inserts 1-sample per-hop latency, but this topology is non-causal under zero-delay M2 scheduling.',
    });
  }
  if (cycles.causalFeedbackEdges.length > 0) {
    diagnostics.push({
      code: 'CAUSAL_FEEDBACK_LOOP',
      severity: 'INFO',
      message:
        `Causal feedback loop detected (${cycles.causalFeedbackEdges.length} edge(s)). ` +
        'Note: causal delay guarantees realizability, not energetic stability.',
    });
  }

  return { diagnostics, cycles };
}

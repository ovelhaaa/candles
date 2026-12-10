/**
 * Dedicated Graph Compiler Web Worker — Candles M2.3
 *
 * Runs Layer-3 Graph IR v2 compilation (`compileDspGraph`) off both the main UI thread
 * and the real-time AudioWorklet thread so structural edits, algebraic cycle detection,
 * topological scheduling, and SHA-256 signature computation never stall audio or UI.
 */

import { compileDspGraph, CompileOptions, CompileResult } from '../dsp/compiler';
import { DspGraph } from '../dsp/contract/types';

export interface CompilerWorkerRequest {
  type: 'COMPILE_GRAPH';
  requestId: number;
  graphRevision: number;
  graph: DspGraph;
  options: CompileOptions;
}

export interface CompilerWorkerResponse {
  type: 'COMPILE_RESULT' | 'COMPILE_ERROR';
  requestId: number;
  graphRevision: number;
  result?: CompileResult;
  error?: string;
}

self.onmessage = (event: MessageEvent<CompilerWorkerRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'COMPILE_GRAPH') return;

  try {
    const result = compileDspGraph(msg.graph, msg.options);
    const resp: CompilerWorkerResponse = {
      type: 'COMPILE_RESULT',
      requestId: msg.requestId,
      graphRevision: msg.graphRevision,
      result,
    };
    (self as unknown as Worker).postMessage(resp);
  } catch (err) {
    const resp: CompilerWorkerResponse = {
      type: 'COMPILE_ERROR',
      requestId: msg.requestId,
      graphRevision: msg.graphRevision,
      error: err instanceof Error ? err.message : String(err),
    };
    (self as unknown as Worker).postMessage(resp);
  }
};

/**
 * Headless DSP Test Harness — M1.1
 *
 * Runs the exact unified ReverbDspKernel (and optionally the full workletCode
 * string inside a controlled AudioWorkletProcessor sandbox) without a browser.
 */

import vm from 'node:vm';
import {
  createDspKernelModule,
  ReverbDspKernelInstance,
  ReverbDspKernelOptions,
} from '../../src/dsp/runtime/reverbKernel.js';
import { workletCode } from '../../src/audio/workletCode';
import {
  DspGraph,
  MacroDefLike,
  NormalizedGraphResult,
  VisualEdgeLike,
  VisualNodeLike,
} from '../../src/dsp/contract/types';
import { normalizeDspGraph } from '../../src/dsp/graph/normalizeGraph';

export const STANDARD_SAMPLE_RATES = [44100, 48000, 96000] as const;

const { ReverbDspKernel } = createDspKernelModule();

export function createHeadlessKernel(
  sampleRate = 48000,
  options: Omit<ReverbDspKernelOptions, 'sampleRate'> = {},
): ReverbDspKernelInstance {
  return new ReverbDspKernel({ sampleRate, ...options });
}

export interface RenderResult {
  outL: Float32Array;
  outR: Float32Array;
  kernel: ReverbDspKernelInstance;
  normalized?: NormalizedGraphResult;
  elapsedMs: number;
}

export function renderDspGraph(
  graph: DspGraph,
  inputL: Float32Array,
  inputR: Float32Array | null,
  sampleRate = 48000,
  blockSize = 128,
  existingKernel?: ReverbDspKernelInstance,
  resetState = false,
): RenderResult {
  const kernel = existingKernel || createHeadlessKernel(sampleRate);
  kernel.setGraph(graph, sampleRate, { resetState });

  const total = inputL.length;
  const inR = inputR || inputL;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);

  const t0 = performance.now();
  for (let offset = 0; offset < total; offset += blockSize) {
    const count = Math.min(blockSize, total - offset);
    kernel.processBlock(
      inputL.subarray(offset, offset + count),
      inR.subarray(offset, offset + count),
      outL.subarray(offset, offset + count),
      outR.subarray(offset, offset + count),
      count,
    );
  }
  const elapsedMs = performance.now() - t0;

  return { outL, outR, kernel, elapsedMs };
}

export function renderVisualGraph(
  nodes: VisualNodeLike[],
  edges: VisualEdgeLike[],
  inputL: Float32Array,
  inputR: Float32Array | null = null,
  options: {
    sampleRate?: number;
    blockSize?: number;
    macros?: Record<string, MacroDefLike>;
    kernel?: ReverbDspKernelInstance;
    resetState?: boolean;
  } = {},
): RenderResult {
  const normalized = normalizeDspGraph(nodes, edges, options.macros || {});
  if (normalized.hasErrors) {
    const msgs = normalized.diagnostics
      .filter((d) => d.severity === 'ERROR')
      .map((d) => `${d.code}: ${d.message}`)
      .join('\n');
    throw new Error(`Normalized graph has errors:\n${msgs}`);
  }
  const res = renderDspGraph(
    normalized.graph,
    inputL,
    inputR,
    options.sampleRate ?? 48000,
    options.blockSize ?? 128,
    options.kernel,
    options.resetState ?? false,
  );
  res.normalized = normalized;
  return res;
}

/**
 * Evaluates the exact `workletCode` string sent to Web Audio's AudioWorklet
 * inside a minimal AudioWorkletProcessor stub to prove bit-exact parity.
 */
export function renderViaWorkletCode(
  graph: DspGraph,
  inputL: Float32Array,
  inputR: Float32Array | null = null,
  sampleRate = 48000,
  blockSize = 128,
): { outL: Float32Array; outR: Float32Array; messages: unknown[] } {
  let registeredCtor: any = null;
  const messages: unknown[] = [];

  class StubAudioWorkletProcessor {
    port: { onmessage: ((e: { data: any }) => void) | null; postMessage: (msg: unknown) => void };
    constructor() {
      this.port = {
        onmessage: null,
        postMessage: (msg: unknown) => {
          messages.push(msg);
        },
      };
    }
  }

  let simTime = 0;
  const sandbox: Record<string, unknown> = {
    AudioWorkletProcessor: StubAudioWorkletProcessor,
    registerProcessor: (_name: string, ctor: unknown) => {
      registeredCtor = ctor;
    },
    sampleRate,
    get currentTime() {
      return simTime;
    },
    Float32Array,
    Math,
    Number,
    Array,
    Object,
    parseInt,
  };

  vm.runInNewContext(workletCode, sandbox);
  if (!registeredCtor) {
    throw new Error('workletCode failed to call registerProcessor');
  }

  const processor = new registeredCtor();
  processor.port.onmessage({
    data: { type: 'SET_GRAPH', graph, sampleRate, resetState: true },
  });

  const total = inputL.length;
  const inR = inputR || inputL;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);

  for (let offset = 0; offset < total; offset += blockSize) {
    const count = Math.min(blockSize, total - offset);
    simTime = offset / sampleRate;
    const blkInL = inputL.subarray(offset, offset + count);
    const blkInR = inR.subarray(offset, offset + count);
    const blkOutL = outL.subarray(offset, offset + count);
    const blkOutR = outR.subarray(offset, offset + count);
    processor.process([[blkInL, blkInR]], [[blkOutL, blkOutR]]);
  }

  return { outL, outR, messages };
}

/** Convenience builders for clean visual graph fixtures */
export function makeNode(
  id: string,
  type: string,
  params: Record<string, unknown> = {},
  extra: { bypassed?: boolean; position?: { x: number; y: number }; selected?: boolean; macroId?: string } = {},
): VisualNodeLike {
  const wrappedParams: Record<string, { value: unknown }> = {};
  for (const [k, v] of Object.entries(params)) {
    if (v && typeof v === 'object' && 'value' in (v as Record<string, unknown>)) {
      wrappedParams[k] = v as { value: unknown };
    } else {
      wrappedParams[k] = { value: v };
    }
  }
  return {
    id,
    type,
    position: extra.position || { x: 0, y: 0 },
    selected: extra.selected ?? false,
    data: {
      type,
      bypassed: extra.bypassed ?? false,
      macroId: extra.macroId,
      params: wrappedParams,
    },
  };
}

export function makeEdge(
  id: string,
  source: string,
  target: string,
  sourceHandle = 'out',
  targetHandle = 'in',
  sourceChannel = 'both',
  targetChannel = 'both',
): VisualEdgeLike {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel, targetChannel },
  };
}

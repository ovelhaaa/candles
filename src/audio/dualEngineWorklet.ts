/**
 * Real Browser AudioWorkletProcessor Entrypoint — Candles M2.3
 *
 * Bundled reproducibly by Vite (`?worker&url`) with ZERO `eval`/`new Function` and
 * ZERO SharedArrayBuffer requirement. Compatible with both `/` and `/candles/` base paths.
 */

import { DualEngineProcessorCore } from './dualEngineProcessorCore';
import { WorkletInboundMessage } from './protocol';

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>,
  ): boolean;
}
declare function registerProcessor(
  name: string,
  processorCtor: new () => AudioWorkletProcessor,
): void;

if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
  class CandlesDualEngineWorkletProcessor extends AudioWorkletProcessor {
    private readonly core: DualEngineProcessorCore;

    constructor() {
      super();
      this.core = new DualEngineProcessorCore({
        sampleRate: typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000,
        onPostMessage: (msg) => {
          this.port.postMessage(msg);
        },
      });

      this.port.onmessage = (event: MessageEvent<WorkletInboundMessage>) => {
        this.core.handleMessage(event.data);
      };
    }

    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
    ): boolean {
      const output = outputs[0];
      if (!output || output.length === 0) return true;

      const outL = output[0];
      const outR = output.length > 1 ? output[1] : output[0];
      const input = inputs[0];
      const inL = input && input.length > 0 ? input[0] : null;
      const inR = input && input.length > 1 ? input[1] : inL;

      this.core.processQuantum(inL, inR, outL, outR, outL.length);
      return true;
    }
  }

  registerProcessor('candles-dual-engine-processor', CandlesDualEngineWorkletProcessor);
}

// Fallback default export for Node.js/tsx module resolution of `?worker&url` imports.
// In Vite builds, the `?worker&url` virtual module plugin replaces this with the bundled asset URL.
export default '';

import { createDspKernelModule } from '../dsp/runtime/reverbKernel.js';

/**
 * AudioWorklet wrapper around the unified ReverbDspKernel.
 *
 * By embedding createDspKernelModule.toString(), the browser AudioWorklet
 * executes the exact same DSP runtime code verified by the headless Node test suite.
 */
export const workletCode = `
const { ReverbDspKernel } = (${createDspKernelModule.toString()})();

class ReverbProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.kernel = new ReverbDspKernel({
      sampleRate: typeof sampleRate !== 'undefined' ? sampleRate : 48000,
      onMessage: (msg) => this.port.postMessage(msg),
      getCurrentTime: () => (typeof currentTime !== 'undefined' ? currentTime : 0),
    });

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'SET_GRAPH') {
        this.kernel.setGraph(msg.graph, msg.sampleRate, { resetState: Boolean(msg.resetState) });
      } else if (msg.type === 'UPDATE_PARAMS') {
        this.kernel.updateParameters(msg.nodes);
      } else if (msg.type === 'SET_AUDIO_FILE') {
        this.kernel.setAudioFile(msg.id, msg.bufferL, msg.bufferR, msg.playing);
      } else if (msg.type === 'PLAY_AUDIO_FILE') {
        this.kernel.playAudioFile(msg.id, msg.playing, msg.resetPtr);
      } else if (msg.type === 'PANIC') {
        this.kernel.resetAllStates();
      } else if (msg.type === 'TRIGGER_LATENCY_PING') {
        this.kernel.triggerLatencyPing(msg.id);
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0] || null;
    const outR = output[1] || null;
    const inL = input && input[0] ? input[0] : null;
    const inR = input && input[1] ? input[1] : inL;
    const numSamples = (outL || inL || []).length;
    if (numSamples === 0) return true;

    this.kernel.processBlock(inL, inR, outL, outR, numSamples);
    return true;
  }
}

registerProcessor('reverb-dsp-processor', ReverbProcessor);
`;

/**
 * Dedicated Acoustic Analysis Web Worker — Candles M1.3.1 (M1.3.1-L)
 *
 * Validates AnalysisConfig before allocation and runs the exact shared ReverbDspKernel +
 * acoustic metrics off the main UI thread so long captures never freeze React.
 */

import { DspDiagnostic, DspGraph } from '../../contract/types';
import { runAcousticAnalysisOnNormalizedGraph } from '../index';
import { AnalysisConfig } from '../types';
import { assertValidAnalysisConfig } from '../validation/configValidator';

export interface WorkerRunMessage {
  type: 'RUN_ANALYSIS';
  jobId: number;
  graph: DspGraph;
  diagnostics: DspDiagnostic[];
  config: AnalysisConfig;
  presetName?: string;
}

self.onmessage = (event: MessageEvent<WorkerRunMessage>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'RUN_ANALYSIS') return;

  try {
    const validConfig = assertValidAnalysisConfig(msg.config);
    const result = runAcousticAnalysisOnNormalizedGraph(
      msg.graph,
      msg.diagnostics,
      validConfig,
      {
        presetName: msg.presetName,
        onProgress: (p) => {
          (self as unknown as Worker).postMessage({
            type: 'PROGRESS',
            jobId: msg.jobId,
            progress: p,
          });
        },
      },
    );

    (self as unknown as Worker).postMessage({
      type: 'RESULT',
      jobId: msg.jobId,
      result,
    });
  } catch (err) {
    (self as unknown as Worker).postMessage({
      type: 'ERROR',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
};

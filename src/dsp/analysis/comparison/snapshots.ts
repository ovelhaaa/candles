/**
 * Deterministic DSP Graph Signature & Analysis Snapshots — Candles M1.3
 *
 * Computes a deterministic FNV-1a 64-bit hex signature over the normalized DSP graph
 * (nodes, types, bypass flags, sorted parameters, edges, ports, stereo routing) while
 * completely ignoring visual editor coordinates (`position`, `selected`, `width`, etc.).
 */

import { DspGraph } from '../../contract/types';
import { AnalysisResult, AnalysisSnapshot } from '../types';

function canonicalizeGraphForSignature(graph: DspGraph): string {
  const sortedNodes = [...graph.nodes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => {
      const sortedParams: Record<string, unknown> = {};
      for (const k of Object.keys(n.parameters).sort()) {
        sortedParams[k] = n.parameters[k];
      }
      return {
        id: n.id,
        type: n.type,
        bypassed: Boolean(n.bypassed),
        parameters: sortedParams,
      };
    });

  const sortedEdges = [...graph.edges]
    .sort((a, b) => {
      const ka = `${a.sourceNodeId}:${a.sourcePortId}->${a.targetNodeId}:${a.targetPortId}:${a.routing.source}:${a.routing.target}`;
      const kb = `${b.sourceNodeId}:${b.sourcePortId}->${b.targetNodeId}:${b.targetPortId}:${b.routing.source}:${b.routing.target}`;
      return ka.localeCompare(kb);
    })
    .map((e) => ({
      s: e.sourceNodeId,
      sp: e.sourcePortId,
      t: e.targetNodeId,
      tp: e.targetPortId,
      rs: e.routing.source,
      rt: e.routing.target,
    }));

  return JSON.stringify({
    v: graph.schemaVersion,
    ts: 'legacy_jacobi_1sample',
    nodes: sortedNodes,
    edges: sortedEdges,
  });
}

/** Deterministic dual 32-bit FNV-1a hash producing a stable 16-hex-character signature */
export function computeDspGraphSignature(graph: DspGraph): string {
  const str = canonicalizeGraphForSignature(graph);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function downsampleArray(arr: Float32Array | undefined, maxLen = 160): number[] {
  if (!arr || arr.length === 0) return [];
  if (arr.length <= maxLen) return Array.from(arr, (v) => Number(v.toFixed(4)));
  const out: number[] = [];
  for (let i = 0; i < maxLen; i++) {
    const idx = Math.min(arr.length - 1, Math.round((i / (maxLen - 1)) * (arr.length - 1)));
    out.push(Number(arr[idx].toFixed(4)));
  }
  return out;
}

export function createAnalysisSnapshot(result: AnalysisResult, name?: string): AnalysisSnapshot {
  const defaultName =
    name?.trim() ||
    `${result.provenance.presetName || 'Snapshot'} (${result.provenance.config.durationSec}s @ ${(result.provenance.config.sampleRate / 1000).toFixed(1)}k)`;

  return {
    id: `snap_${result.id}`,
    name: defaultName,
    createdAtIso: result.provenance.timestampIso,
    graphSignature: result.provenance.graphSignature,
    provenance: result.provenance,
    system: result.system,
    summary: {
      durationSec: result.render.durationSec,
      sampleRate: result.render.sampleRate,
      peakL: result.render.peakL,
      peakR: result.render.peakR,
      faultCount: result.render.faultCount,
      bufferLimitHitCount: result.render.bufferLimitEvents.reduce((acc, e) => acc + e.hitCount, 0),
      statusL: result.decayL.status,
      statusR: result.decayR.status,
      edtL: result.decayL.edt,
      t20L: result.decayL.t20,
      t30L: result.decayL.t30,
      t20R: result.decayR.t20,
      t30R: result.decayR.t30,
      c50DbL: result.decayL.clarity.c50Db,
      c80DbL: result.decayL.clarity.c80Db,
      d50L: result.decayL.clarity.d50,
      centerTimeMsL: result.decayL.clarity.centerTimeMs,
      mixingTimeMsL: result.echoDensityL?.mixingTimeMs ?? null,
      mixingConfidenceL: result.echoDensityL?.mixingConfidence ?? null,
      globalCorrelation: result.stereo.globalCorrelation,
      earlyCorrelation: result.stereo.earlyCorrelation,
      lateCorrelation: result.stereo.lateCorrelation,
      sideToMidRatioDb: result.stereo.sideToMidRatioDb,
      stereoWidthIndex: result.stereo.stereoWidthIndex,
    },
    curves: {
      edcTimesSec: downsampleArray(result.decayL.edcTimesSec, 160),
      edcDbL: downsampleArray(result.decayL.edcCurveDb, 160),
      edcDbR: downsampleArray(result.decayR.edcCurveDb, 160),
      octaveBandsL: (result.octaveBandsL?.bands ?? []).map((b) => ({
        centerFreqHz: b.centerFreqHz,
        t20Sec: b.t20.valid ? b.t20.valueSec : null,
        t30Sec: b.t30.valid ? b.t30.valueSec : null,
        edtSec: b.edt.valid ? b.edt.valueSec : null,
        valid: b.valid,
      })),
      nedTimesSec: downsampleArray(result.echoDensityL?.timesSec, 160),
      nedL: downsampleArray(result.echoDensityL?.ned, 160),
      plotFreqHz: downsampleArray(result.spectral?.plotFreqHz, 160),
      plotMagDbL: downsampleArray(result.spectral?.plotMagDbL, 160),
    },
  };
}

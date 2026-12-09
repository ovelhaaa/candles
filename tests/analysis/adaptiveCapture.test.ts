/**
 * M1.3.1-E — Qualified Adaptive Capture Tests (9 Topologies vs Full Reference Renders)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { runAcousticAnalysis } from '../../src/dsp/analysis';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(id: string, type: string, paramOverrides: Record<string, number | string> = {}) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params } };
}

function makeEdge(id: string, source: string, target: string, sourceHandle = 'out', targetHandle = 'in-1') {
  return {
    id,
    source,
    target,
    sourceHandle,
    targetHandle,
    data: { sourceChannel: 'both', targetChannel: 'both' },
  };
}

const adaptiveCfg = (maxDurationSec = 6.0) => ({
  enabled: true,
  initialDurationSec: Math.min(2.0, maxDurationSec),
  maxDurationSec,
  minObservationSec: Math.min(0.5, maxDurationSec * 0.5),
  residualEnergyDbThreshold: -65,
  windowSec: 0.25,
});

test('M1.3.1-E: short decay stops early safely and matches full render T20', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('c', 'comb', { delayMs: 25, feedback: 0.55, damping: 0.1 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [makeEdge('e1', 'in', 'c'), makeEdge('e2', 'c', 'out', 'out', 'in')];

  const full = runAcousticAnalysis(
    { nodes, edges },
    { sampleRate: 48000, durationSec: 4.0, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const adapt = runAcousticAnalysis(
    { nodes, edges },
    {
      sampleRate: 48000,
      durationSec: 4.0,
      adaptiveCapture: adaptiveCfg(4.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.equal(adapt.render.adaptiveDiagnostics?.earlyStopAllowed, true);
  assert.equal(adapt.render.adaptiveStoppedEarly, true);
  assert.ok(adapt.render.durationSec < 3.5);
  assert.ok(full.decayL.t20.valueSec !== null && adapt.decayL.t20.valueSec !== null);
  assert.ok(Math.abs(full.decayL.t20.valueSec! - adapt.decayL.t20.valueSec!) < 0.02);
});

test('M1.3.1-E: long pre-delay (1.8s) NEVER stops early before signal arrives', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('d', 'delay', { delayMs: 1800 }),
    makeNode('c', 'comb', { delayMs: 30, feedback: 0.5, damping: 0.1 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'd'),
    makeEdge('e2', 'd', 'c'),
    makeEdge('e3', 'c', 'out', 'out', 'in'),
  ];

  const adapt = runAcousticAnalysis(
    { nodes, edges },
    {
      sampleRate: 48000,
      durationSec: 5.0,
      adaptiveCapture: adaptiveCfg(5.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.ok(
    adapt.render.durationSec >= 2.1,
    `Adaptive capture must wait past 1.8s pre-delay (captured ${adapt.render.durationSec.toFixed(2)}s)`,
  );
  assert.ok(adapt.render.peakL > 0.5, `Must capture delayed impulse peak, got ${adapt.render.peakL}`);
  assert.ok((adapt.render.adaptiveDiagnostics?.staticMinDelayBoundSec ?? 0) >= 1.8);
});

test('M1.3.1-E: sparse 1.5s echo delay+feedback does NOT stop early while energy resides in internal delay line', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1.0, gain2: 0.65, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('d', 'delay', { delayMs: 1500 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'out', 'out', 'in'),
    makeEdge('e3', 'mix', 'd', 'out', 'in-1'),
    makeEdge('e4', 'd', 'mix', 'out', 'in-2'),
  ];

  const adapt = runAcousticAnalysis(
    { nodes, edges },
    {
      sampleRate: 48000,
      durationSec: 5.0,
      adaptiveCapture: {
        enabled: true,
        initialDurationSec: 2.0,
        maxDurationSec: 5.0,
        minObservationSec: 0.4,
        residualEnergyDbThreshold: -60,
        windowSec: 0.25,
      },
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  // Between 0.1s and 1.49s the output is completely silent, yet the delay line holds energy=1.0!
  // Adaptive capture MUST continue past multiple 1.5s repeats instead of stopping at 0.5s.
  assert.ok(
    adapt.render.durationSec >= 4.5,
    `Sparse 1.5s echo must NOT stop early during silent gaps (captured ${adapt.render.durationSec.toFixed(2)}s)`,
  );
  assert.equal(adapt.render.adaptiveDiagnostics?.internalBufferEnergyChecked, true);
});

test('M1.3.1-E: noiseBurstSilence waits until after active excitation duration before permitting early stop', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('c', 'comb', { delayMs: 20, feedback: 0.45, damping: 0.1 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [makeEdge('e1', 'in', 'c'), makeEdge('e2', 'c', 'out', 'out', 'in')];

  const adapt = runAcousticAnalysis(
    { nodes, edges },
    {
      sampleRate: 48000,
      durationSec: 4.0,
      excitation: { kind: 'noiseBurstSilence', amplitude: 0.5, activeDurationSec: 1.0, seed: 7 },
      adaptiveCapture: adaptiveCfg(4.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );

  assert.ok(adapt.render.durationSec >= 1.25);
  assert.ok((adapt.render.adaptiveDiagnostics?.excitationEndSec ?? 0) >= 0.99);
});

test('M1.3.1-E: continuous excitation, autonomous LFO, and modulated delay cleanly disable early stop with explicit diagnostics', () => {
  const simpleNodes = [
    makeNode('in', 'audioIn'),
    makeNode('g', 'mixer', { gain1: 0.8, gain2: 0, gain3: 0, gain4: 0, masterGain: 1.0 }),
    makeNode('out', 'audioOut'),
  ];
  const simpleEdges = [makeEdge('e1', 'in', 'g'), makeEdge('e2', 'g', 'out', 'out', 'in')];

  // 1. Continuous excitation
  const contRes = runAcousticAnalysis(
    { nodes: simpleNodes, edges: simpleEdges },
    {
      sampleRate: 48000,
      durationSec: 1.0,
      excitation: { kind: 'whiteNoise', amplitude: 0.25, seed: 11 },
      adaptiveCapture: adaptiveCfg(1.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(contRes.render.adaptiveDiagnostics?.earlyStopAllowed, false);
  assert.equal(contRes.render.adaptiveStoppedEarly, false);
  assert.ok(contRes.render.adaptiveDiagnostics?.earlyStopDisabledReason);

  // 2. Autonomous LFO wired to audioOut
  const lfoRes = runAcousticAnalysis(
    {
      nodes: [
        makeNode('in', 'audioIn'),
        makeNode('lfo', 'lfo', { rate: 2, depth: 0.5 }),
        makeNode('out', 'audioOut'),
      ],
      edges: [makeEdge('e1', 'in', 'out', 'out', 'in'), makeEdge('e2', 'lfo', 'out', 'out', 'in')],
    },
    {
      sampleRate: 48000,
      durationSec: 1.0,
      adaptiveCapture: adaptiveCfg(1.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(lfoRes.render.adaptiveDiagnostics?.earlyStopAllowed, false);
  assert.equal(lfoRes.render.adaptiveStoppedEarly, false);

  // 3. Modulated delay (dynamic delay time)
  const modRes = runAcousticAnalysis(
    {
      nodes: [
        makeNode('in', 'audioIn'),
        makeNode('lfo', 'lfo', { rate: 1, depth: 1 }),
        makeNode('md', 'modDelay', { baseDelayMs: 40, modDepthMs: 10 }),
        makeNode('out', 'audioOut'),
      ],
      edges: [
        makeEdge('e1', 'in', 'md', 'out', 'in-1'),
        makeEdge('e2', 'lfo', 'md', 'out', 'in-2'),
        makeEdge('e3', 'md', 'out', 'out', 'in'),
      ],
    },
    {
      sampleRate: 48000,
      durationSec: 1.0,
      adaptiveCapture: adaptiveCfg(1.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(modRes.render.adaptiveDiagnostics?.earlyStopAllowed, false);
  assert.equal(modRes.render.adaptiveStoppedEarly, false);
});

test('M1.3.1-E: dual-stage cascaded reverb and silent graph behave predictably under adaptive capture', () => {
  // Dual-stage reverb (pre-delay + comb -> delay + comb)
  const dualNodes = [
    makeNode('in', 'audioIn'),
    makeNode('d1', 'delay', { delayMs: 250 }),
    makeNode('c1', 'comb', { delayMs: 29, feedback: 0.55, damping: 0.2 }),
    makeNode('d2', 'delay', { delayMs: 350 }),
    makeNode('c2', 'comb', { delayMs: 37, feedback: 0.55, damping: 0.2 }),
    makeNode('out', 'audioOut'),
  ];
  const dualEdges = [
    makeEdge('e1', 'in', 'd1'),
    makeEdge('e2', 'd1', 'c1'),
    makeEdge('e3', 'c1', 'd2'),
    makeEdge('e4', 'd2', 'c2'),
    makeEdge('e5', 'c2', 'out', 'out', 'in'),
  ];

  const dualFull = runAcousticAnalysis(
    { nodes: dualNodes, edges: dualEdges },
    { sampleRate: 48000, durationSec: 4.0, computeOctaveBands: false, computeEchoDensity: false, computeSpectral: false },
  );
  const dualAdapt = runAcousticAnalysis(
    { nodes: dualNodes, edges: dualEdges },
    {
      sampleRate: 48000,
      durationSec: 4.0,
      adaptiveCapture: adaptiveCfg(4.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.ok(dualAdapt.render.peakL > 0.1);
  assert.ok(Math.abs(dualAdapt.render.peakL - dualFull.render.peakL) < 1e-4);

  // Completely silent graph (disconnected audioIn -> audioOut)
  const silentAdapt = runAcousticAnalysis(
    { nodes: [makeNode('in', 'audioIn'), makeNode('out', 'audioOut')], edges: [] },
    {
      sampleRate: 48000,
      durationSec: 3.0,
      adaptiveCapture: adaptiveCfg(3.0),
      computeOctaveBands: false,
      computeEchoDensity: false,
      computeSpectral: false,
    },
  );
  assert.equal(silentAdapt.render.adaptiveStoppedEarly, true);
  assert.equal(silentAdapt.decayL.status, 'silent');
});

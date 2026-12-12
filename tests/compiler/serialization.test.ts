import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileDspGraph,
  deserializeAndValidateGraphIR,
  serializeGraphIR,
} from '../../src/dsp/compiler';
import { PRIMITIVE_SPECS } from '../../src/dsp/contract/primitives';
import { DSP_GRAPH_SCHEMA_VERSION, DspEdge, DspGraph, DspNode, DspNodeType } from '../../src/dsp/contract/types';

function makeNode(id: string, type: DspNodeType, paramOverrides: Record<string, number> = {}): DspNode {
  const spec = PRIMITIVE_SPECS[type];
  const parameters: DspNode['parameters'] = {};
  for (const [k, pSpec] of Object.entries(spec.params)) {
    const raw = Object.prototype.hasOwnProperty.call(paramOverrides, k) ? paramOverrides[k] : pSpec.defaultValue;
    if (pSpec.kind === 'scalar') parameters[k] = { kind: 'scalar', value: Number(raw) };
    else if (pSpec.kind === 'expression') parameters[k] = { kind: 'expression', value: String(raw) };
    else if (pSpec.kind === 'number_array') parameters[k] = { kind: 'number_array', value: [] };
    else parameters[k] = { kind: 'matrix', size: pSpec.size, value: pSpec.defaultValue };
  }
  return {
    id,
    type,
    inputs: spec.inputs.map((p) => ({ ...p })),
    outputs: spec.outputs.map((p) => ({ ...p })),
    parameters,
    bypassed: false,
  };
}

function makeEdge(id: string, s: string, sp: string, t: string, tp: string): DspEdge {
  return { id, sourceNodeId: s, sourcePortId: sp, targetNodeId: t, targetPortId: tp, routing: { source: 'both', target: 'both' } };
}

function sampleGraph(): DspGraph {
  return {
    schemaVersion: DSP_GRAPH_SCHEMA_VERSION,
    nodes: [
      makeNode('in', 'audioIn'),
      makeNode('d1', 'delay', { delayMs: 20, feedback: 0.4 }),
      makeNode('lp1', 'lpf', { cutoff: 3500 }),
      makeNode('out', 'audioOut'),
    ],
    edges: [
      makeEdge('e1', 'in', 'out', 'd1', 'in-1'),
      makeEdge('e2', 'd1', 'out', 'lp1', 'in-1'),
      makeEdge('e3', 'lp1', 'out', 'out', 'in'),
    ],
  };
}

test('Group I: Canonical serialization round-trip produces bit-identical JSON and identical SHA-256 signatures across runs', () => {
  const r1 = compileDspGraph(sampleGraph(), { sampleRate: 48000, memoryProfile: 'flexible' });
  const r2 = compileDspGraph(sampleGraph(), { sampleRate: 48000, memoryProfile: 'flexible' });
  assert.ok(r1.ir && r2.ir);

  const json1 = serializeGraphIR(r1.ir, true);
  const json2 = serializeGraphIR(r2.ir, true);
  assert.equal(json1, json2);

  const dec = deserializeAndValidateGraphIR(json1);
  assert.equal(dec.ok, true);
  assert.ok(dec.ir);
  assert.equal(serializeGraphIR(dec.ir, true), json1);
  assert.equal(dec.ir.signatures.integrityHashSha256, r1.ir.signatures.integrityHashSha256);
});

test('Group I: Strict deserializer rejects malformed JSON, prototype pollution keys, bad schema/semantics, tampered hash, and tampered schedule', () => {
  const res = compileDspGraph(sampleGraph());
  assert.ok(res.ir);
  const validJson = serializeGraphIR(res.ir, false);

  // 1. Malformed JSON
  assert.equal(deserializeAndValidateGraphIR('{not valid json').ok, false);

  // 2. Prototype pollution key
  assert.equal(
    deserializeAndValidateGraphIR(`{"__proto__": {"polluted": true}, "irSchemaVersion": 1}`).ok,
    false,
  );

  // 3. Unknown schema version
  const badVersion = JSON.parse(validJson);
  badVersion.irSchemaVersion = 999;
  const rVer = deserializeAndValidateGraphIR(JSON.stringify(badVersion));
  assert.equal(rVer.ok, false);
  assert.ok(rVer.diagnostics.some((d) => d.code === 'INVALID_IR_SCHEMA'));

  // 4. Unknown temporal semantics
  const badSem = JSON.parse(validJson);
  badSem.temporalSemantics = 'future_unknown_v99';
  assert.equal(deserializeAndValidateGraphIR(JSON.stringify(badSem)).ok, false);

  // 5. Tampered payload (modified sampleRate without recomputing integrity hash)
  const tamperedPayload = JSON.parse(validJson);
  tamperedPayload.sampleRate = 96000;
  const rTamper = deserializeAndValidateGraphIR(JSON.stringify(tamperedPayload));
  assert.equal(rTamper.ok, false);
  assert.ok(rTamper.diagnostics.some((d) => d.message.includes('integrity hash mismatch')));

  // 6. Tampered schedule order
  const tamperedSched = JSON.parse(validJson);
  tamperedSched.schedule.orderedOperationIds.reverse();
  const rSched = deserializeAndValidateGraphIR(JSON.stringify(tamperedSched));
  assert.equal(rSched.ok, false);
  assert.ok(rSched.diagnostics.some((d) => d.code === 'INVALID_EXECUTION_SCHEDULE'));

  // 7. Broken dependency reference
  const brokenDep = JSON.parse(validJson);
  brokenDep.dependencies[0].toOpId = 'op:ghost:compute';
  assert.equal(deserializeAndValidateGraphIR(JSON.stringify(brokenDep)).ok, false);
});

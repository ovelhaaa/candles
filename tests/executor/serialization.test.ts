/**
 * M2.2.0 & M2.2.50 — Graph IR Schema v2 Qualification, Full Matrix/AST Preservation,
 * Per-Operation CV Schedule Verification & Untrusted IR Defensive Validation Tests
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compileVisualGraph,
  deserializeAndValidateGraphIR,
  GRAPH_IR_SCHEMA_VERSION,
  GraphIR,
  serializeGraphIR,
  validateGraphIR,
  validateGraphIRForExecution,
  verifyExecutionSchedule,
} from '../../src/dsp/compiler';
import { createCausalExecutor } from '../../src/dsp/executor';
import { NODE_TYPES } from '../../src/config/nodeTypes';

function makeNode(
  id: string,
  type: string,
  paramOverrides: Record<string, any> = {},
  extra: Record<string, any> = {},
) {
  const def = (NODE_TYPES as any)[type];
  const params: Record<string, any> = def?.params ? JSON.parse(JSON.stringify(def.params)) : {};
  for (const [k, v] of Object.entries(paramOverrides)) {
    if (params[k]) params[k].value = v;
    else params[k] = { value: v };
  }
  return { id, type, position: { x: 0, y: 0 }, data: { ...def, params, ...extra } };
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

test('M2.2.0-A: Graph IR Schema v2 preserves full 4x4/8x8 exact matrices (including 1e-7 perturbation) and math ASTs across serialize/deserialize round-trip', () => {
  const perturbed4 = [
    [0.5 + 1e-7, 0.5, 0.5, 0.5],
    [0.5, -0.5, 0.5, -0.5],
    [0.5, 0.5, -0.5, -0.5],
    [0.5, -0.5, -0.5, 0.5],
  ];
  const custom8: number[][] = [];
  for (let r = 0; r < 8; r++) {
    const row: number[] = [];
    for (let c = 0; c < 8; c++) {
      row.push(r === c ? 0.75 + r * 1e-6 : -0.1 + (r + c) * 1e-5);
    }
    custom8.push(row);
  }

  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('f4', 'fdn4', { matrix: perturbed4, decay: 0.7 }),
    makeNode('f8', 'fdn8', { matrix: custom8, decay: 0.6 }),
    makeNode('m', 'math', { expression: 'a * 0.5 + sin(b) * 0.25' }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'f4', 'out', 'in-1'),
    makeEdge('e2', 'f4', 'f8', 'out-1', 'in-1'),
    makeEdge('e3', 'f8', 'm', 'out-1', 'in-1'),
    makeEdge('e4', 'm', 'out', 'out', 'in'),
  ];

  const compiled = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000 });
  assert.equal(compiled.ok, true);
  assert.ok(compiled.ir);
  assert.equal(compiled.ir.irSchemaVersion, GRAPH_IR_SCHEMA_VERSION);
  assert.equal(compiled.ir.irSchemaVersion, 2);

  // Verify matrix parameter slots carry full exact flattened arrays and exact classification
  const f4MatSlot = compiled.ir.parameterSlots.find((p) => p.nodeId === 'f4' && p.paramName === 'matrix');
  assert.ok(f4MatSlot);
  assert.equal(f4MatSlot.value.kind, 'matrix');
  if (f4MatSlot.value.kind === 'matrix') {
    assert.equal(f4MatSlot.value.rows, 4);
    assert.equal(f4MatSlot.value.columns, 4);
    assert.equal(f4MatSlot.value.coefficients.length, 16);
    assert.equal(f4MatSlot.value.matrixKind, 'generic');
    assert.equal(f4MatSlot.value.coefficients[0], 0.5 + 1e-7);
  }

  const f8MatSlot = compiled.ir.parameterSlots.find((p) => p.nodeId === 'f8' && p.paramName === 'matrix');
  assert.ok(f8MatSlot);
  assert.equal(f8MatSlot.value.kind, 'matrix');
  if (f8MatSlot.value.kind === 'matrix') {
    assert.equal(f8MatSlot.value.rows, 8);
    assert.equal(f8MatSlot.value.columns, 8);
    assert.equal(f8MatSlot.value.coefficients.length, 64);
    assert.equal(f8MatSlot.value.matrixKind, 'generic');
    assert.equal(f8MatSlot.value.coefficients[0], 0.75);
  }

  const mathSlot = compiled.ir.parameterSlots.find((p) => p.nodeId === 'm' && p.paramName === 'expression');
  assert.ok(mathSlot);
  assert.equal(mathSlot.value.kind, 'expression');
  if (mathSlot.value.kind === 'expression') {
    assert.equal(mathSlot.value.source, 'a * 0.5 + sin(b) * 0.25');
    assert.ok(mathSlot.value.compiledAst);
  }

  // Round-trip serialization -> deserialization -> execution produces bit-identical output
  const json = serializeGraphIR(compiled.ir);
  const deser = deserializeAndValidateGraphIR(json);
  assert.equal(deser.ok, true, `Deserialize failed: ${deser.diagnostics.map((d) => d.message).join('; ')}`);
  assert.ok(deser.ir);
  assert.equal(deser.ir.signatures.compilationSignature, compiled.ir.signatures.compilationSignature);
  assert.equal(deser.ir.signatures.integrityHashSha256, compiled.ir.signatures.integrityHashSha256);

  const execA = createCausalExecutor();
  const execB = createCausalExecutor();
  assert.equal(execA.prepare(compiled.ir, { enableParamSmoothing: false }).ok, true);
  assert.equal(execB.prepare(deser.ir, { enableParamSmoothing: false }).ok, true);

  const inL = new Float32Array(256);
  const inR = new Float32Array(256);
  inL[0] = 1;
  inR[0] = -0.5;
  const outLA = new Float32Array(256);
  const outRA = new Float32Array(256);
  const outLB = new Float32Array(256);
  const outRB = new Float32Array(256);
  execA.processBlock(inL, inR, outLA, outRA, 256);
  execB.processBlock(inL, inR, outLB, outRB, 256);

  for (let i = 0; i < 256; i++) {
    assert.equal(outLA[i], outLB[i]);
    assert.equal(outRA[i], outRB[i]);
  }
});

test('M2.2.0-B: Per-operation CV parameter bindings are scheduled strictly before consuming phase and verified by schedule verifier', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('lfo', 'lfo', { rate: 3, depth: 5 }),
    makeNode('d', 'delay', { delayMs: 10, feedback: 0.3 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'd', 'out', 'in-1'),
    makeEdge('e2', 'lfo', 'd', 'out', 'param-delayMs'),
    makeEdge('e3', 'd', 'out', 'out', 'in'),
  ];

  const compiled = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000 });
  assert.equal(compiled.ok, true);
  assert.ok(compiled.ir?.schedule);
  const ir = compiled.ir;

  const readOp = ir.operations.find((op) => op.nodeId === 'd' && op.kind === 'READ_STATE');
  const writeOp = ir.operations.find((op) => op.nodeId === 'd' && op.kind === 'WRITE_STATE');
  assert.ok(readOp && writeOp);

  // delayMs parameter slot MUST be bound to READ_STATE, feedback to WRITE_STATE
  const delaySlot = ir.parameterSlots.find((p) => p.nodeId === 'd' && p.paramName === 'delayMs');
  assert.ok(delaySlot);
  assert.ok(readOp.parameterSlotIds.includes(delaySlot.id));
  assert.ok(delaySlot.cvSignalSlotId);

  // Verify legitimate schedule passes
  const okCheck = verifyExecutionSchedule(
    ir.operations,
    ir.dependencies,
    ir.signalSlots,
    ir.parameterSlots,
    ir.stateSlots,
    ir.bufferSlots,
    ir.schedule!.orderedOperationIds,
  );
  assert.equal(okCheck.valid, true, okCheck.errors.join('; '));

  // Tamper: move delay READ_STATE BEFORE the CV route operation that produces delaySlot.cvSignalSlotId
  const cvProducerOp = ir.operations.find((op) =>
    op.outputSignalSlotIds.includes(delaySlot.cvSignalSlotId!),
  );
  assert.ok(cvProducerOp);
  const tampered = [...ir.schedule!.orderedOperationIds];
  const iRead = tampered.indexOf(readOp.id);
  const iCv = tampered.indexOf(cvProducerOp.id);
  assert.ok(iCv < iRead, 'CV route must precede READ_STATE in valid schedule');
  tampered[iCv] = readOp.id;
  tampered[iRead] = cvProducerOp.id;

  const badCheck = verifyExecutionSchedule(
    ir.operations,
    ir.dependencies,
    ir.signalSlots,
    ir.parameterSlots,
    ir.stateSlots,
    ir.bufferSlots,
    tampered,
  );
  assert.equal(badCheck.valid, false, 'Schedule verifier MUST reject CV route scheduled after consuming op');
});

test('M2.2.0-E: Strict IR validator and executor.prepare() reject v1 IRs and malformed/forged/unsafe IRs without throwing', () => {
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('m', 'math', { expression: 'a + 1' }),
    makeNode('f4', 'fdn4'),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'm', 'out', 'in-1'),
    makeEdge('e2', 'm', 'f4', 'out', 'in-1'),
    makeEdge('e3', 'f4', 'out', 'out-1', 'in'),
  ];
  const compiled = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000 });
  assert.equal(compiled.ok, true);
  const validIR = compiled.ir!;

  const cloneIR = (): any => JSON.parse(JSON.stringify(validIR));

  // 1. Legacy Schema v1 rejected with UNSUPPORTED_IR_VERSION
  const v1Ir = cloneIR();
  v1Ir.irSchemaVersion = 1;
  const v1Res = validateGraphIR(v1Ir);
  assert.equal(v1Res.ok, false);
  assert.ok(v1Res.diagnostics.some((d) => d.code === 'UNSUPPORTED_IR_VERSION'));

  // 2. Forged integrity hash rejected
  const forged = cloneIR();
  forged.signatures.integrityHashSha256 = '0000000000000000000000000000000000000000000000000000000000000000';
  assert.equal(validateGraphIRForExecution(forged).ok, false);

  // 3. Truncated matrix rejected
  const truncMat = cloneIR();
  const matSlot = truncMat.parameterSlots.find((p: any) => p.value?.kind === 'matrix');
  matSlot.value.coefficients = [1, 2, 3];
  assert.equal(validateGraphIRForExecution(truncMat).ok, false);

  // 4. NaN / non-finite scalar rejected
  const nanScalar = cloneIR();
  nanScalar.parameterSlots[0].value = { kind: 'scalar', value: Number.NaN };
  assert.equal(validateGraphIRForExecution(nanScalar).ok, false);

  // 5. Unsafe/malformed AST injected into expression slot rejected
  const badAst = cloneIR();
  const exprSlot = badAst.parameterSlots.find((p: any) => p.value?.kind === 'expression');
  exprSlot.value.compiledAst = { type: 'call', fn: 'eval', args: [{ type: 'var', name: 'a' }] };
  assert.equal(validateGraphIRForExecution(badAst).ok, false);

  // 6. Broken input binding slot ID rejected
  const badBinding = cloneIR();
  const opWithBinding = badBinding.operations.find((o: any) => o.inputBindings?.length > 0);
  opWithBinding.inputBindings[0].signalSlotId = 'sig_nonexistent';
  assert.equal(validateGraphIRForExecution(badBinding).ok, false);

  // 7. Duplicate signal slot ID rejected
  const dupSig = cloneIR();
  dupSig.signalSlots.push({ ...dupSig.signalSlots[0] });
  assert.equal(validateGraphIRForExecution(dupSig).ok, false);

  // 8. Null entry in operations array rejected without throwing
  const nullOp = cloneIR();
  nullOp.operations[0] = null;
  assert.equal(validateGraphIRForExecution(nullOp).ok, false);

  // 9. Null schedule rejected for execution
  const nullSched = cloneIR();
  nullSched.schedule = null;
  assert.equal(validateGraphIRForExecution(nullSched).ok, false);

  // 10. Negative buffer capacity rejected (compile a graph with a delay first)
  const delayIr = JSON.parse(
    JSON.stringify(
      compileVisualGraph(
        [makeNode('in', 'audioIn'), makeNode('d', 'delay', { delayMs: 2 }), makeNode('out', 'audioOut')],
        [makeEdge('e1', 'in', 'd'), makeEdge('e2', 'd', 'out', 'out', 'in')],
        {},
        { sampleRate: 48000 },
      ).ir!,
    ),
  );
  delayIr.bufferSlots[0].capacitySamples = -10;
  assert.equal(validateGraphIRForExecution(delayIr).ok, false);

  // 11. Tampered schedule order rejected
  const badSched = cloneIR();
  badSched.schedule.orderedOperationIds = [...badSched.schedule.orderedOperationIds].reverse();
  assert.equal(validateGraphIRForExecution(badSched).ok, false);

  // 12. Executor prepare() returns ok:false cleanly for ALL malformed IRs (zero uncaught throws)
  const exec = createCausalExecutor();
  for (const bad of [v1Ir, forged, truncMat, nanScalar, badAst, badBinding, dupSig, nullOp, nullSched, delayIr, badSched, null, {}]) {
    const prep = exec.prepare(bad as GraphIR);
    assert.equal(prep.ok, false);
    assert.ok(prep.diagnostics.length > 0);
  }
});

test('M2.2.0-C: CompileOptions.conservativeCausality records explicit causalityAssumptions and alters conditional direct-feedthrough conservatively', () => {
  // Allpass with g=0 inside an external feedback loop:
  // - Default (exact value-aware): compilable, records conditional causality assumption on allpass.gain
  // - Conservative mode: assumes worst-case direct feedthrough -> rejects as ALGEBRAIC_CYCLE
  const nodes = [
    makeNode('in', 'audioIn'),
    makeNode('mix', 'mixer', { gain1: 1, gain2: 0.5, gain3: 0, gain4: 0, masterGain: 1 }),
    makeNode('ap', 'allpass', { delayMs: 2.0, gain: 0.0 }),
    makeNode('out', 'audioOut'),
  ];
  const edges = [
    makeEdge('e1', 'in', 'mix', 'out', 'in-1'),
    makeEdge('e2', 'mix', 'ap', 'out', 'in-1'),
    makeEdge('e3', 'ap', 'mix', 'out', 'in-2'),
    makeEdge('e4', 'mix', 'out', 'out', 'in'),
  ];

  const exactRes = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000, conservativeCausality: false });
  assert.equal(exactRes.ok, true);
  assert.ok(exactRes.ir);
  assert.equal(exactRes.ir.conservativeCausality, false);
  assert.ok(
    exactRes.ir.causalityAssumptions.some((a) => a.nodeId === 'ap' && a.paramName === 'gain'),
    'Exact compilation must explicitly record conditional causality assumption on allpass.gain',
  );

  const consRes = compileVisualGraph(nodes, edges, {}, { sampleRate: 48000, conservativeCausality: true });
  assert.equal(consRes.ok, false);
  assert.ok(consRes.diagnostics.some((d) => d.code === 'ALGEBRAIC_CYCLE'));
});

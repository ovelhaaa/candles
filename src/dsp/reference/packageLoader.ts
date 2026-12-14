/**
 * Independent Reference DSP Package Loader, Cross-File Consistency Validator & Corruption Test Suite — Candles M3.5.2
 *
 * CRITICAL ARCHITECTURE BOUNDARY:
 *  - ZERO imports from `src/config/signatureSeriesPresets.ts` or `SignatureSeriesCandidate`!
 *  - Reconstructs the DSP graph, Graph IR, CausalExecutor, all 14 fixtures, and all real
 *    executor traces strictly from the exported package files alone.
 *  - Performs full SHA-256 verification on EVERY JSON, binary PCM, and trace file.
 *  - Validates cross-file consistency across graph, IR, effective config, matrices A/B/C/D,
 *    delay layout, absorption SOS coeffs, modulation lines/phases/seeds, parameter contract,
 *    precision contract, fixture index, and traces.
 *  - Includes the complete 12-case individual corruption test suite proving zero silent bypasses.
 */

import { compileVisualGraph, GraphIR } from '../compiler';
import { VisualEdgeLike, VisualNodeLike } from '../contract/types';
import { createCausalExecutor, ExecutorTraceSampleSnapshot } from '../executor';
import { designFdnAbsorption } from '../absorption';
import { resolveStereoFdnLayout } from '../fdn/topology/stereoFdnLayout';
import { compareStereoPcm, decodePlanarFloat32LE } from './pcmComparator';
import { sha256Bytes } from './sha256';
import type {
  ExecutorTraceFileV1_1,
  FixtureV1_1Metadata,
  PackageV1_1Manifest,
} from './referencePackageV1_1';

export interface PackageValidationFixtureOutcome {
  id: string;
  totalSamples: number;
  passed: boolean;
  inputSha256Match: boolean;
  outputSha256Match: boolean;
  exactBitParityFloat32: boolean;
  maxAbsError: number;
  rmsError: number;
  onsetParityExact: boolean;
  eventsVerified: number;
  eventsMismatched: number;
  traceVerified: boolean;
  traceCheckpointsChecked: number;
  traceMaxAbsDiff: number;
  errors: string[];
}

export interface IndependentPackageValidationReport {
  passed: boolean;
  packageId: string | null;
  algorithmId: string | null;
  algorithmVersion: string | null;
  packageFormatVersion: string | null;
  effectiveConfigDigest: string | null;
  filesVerifiedCount: number;
  checks: {
    manifestValid: boolean;
    allManifestFilesPresentAndHashValid: boolean;
    crossFileConsistencyValid: boolean;
    graphRecompileValid: boolean;
    all14FixturesReproducedBitExact: boolean;
    allEventTimelinesVerified: boolean;
    allTracesReproducedExact: boolean;
  };
  fixtureOutcomes: PackageValidationFixtureOutcome[];
  errors: string[];
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function parseJsonFile<T>(files: Map<string, Uint8Array>, relPath: string, errors: string[]): T | null {
  const raw = files.get(relPath);
  if (!raw) {
    errors.push(`Missing required package file: ${relPath}`);
    return null;
  }
  try {
    return JSON.parse(decodeUtf8(raw)) as T;
  } catch (err) {
    errors.push(`Malformed JSON in ${relPath}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

function deepNumericEqual(a: unknown, b: unknown, tol = 1e-9): boolean {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= tol;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepNumericEqual(a[i], b[i], tol)) return false;
    }
    return true;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as Record<string, unknown>).sort();
    const kb = Object.keys(b as Record<string, unknown>).sort();
    if (ka.length !== kb.length) return false;
    for (let i = 0; i < ka.length; i++) {
      if (ka[i] !== kb[i]) return false;
      if (
        !deepNumericEqual(
          (a as Record<string, unknown>)[ka[i]],
          (b as Record<string, unknown>)[kb[i]],
          tol,
        )
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
}

function containsNonFinite(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      if (containsNonFinite(value[i])) return true;
    }
    return false;
  }
  if (value && typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      if (containsNonFinite(v)) return true;
    }
  }
  return false;
}

function compareTraceSnapshots(
  expected: ExecutorTraceSampleSnapshot[],
  actual: ExecutorTraceSampleSnapshot[],
): { matched: boolean; maxAbsDiff: number; mismatchReason: string | null } {
  if (expected.length !== actual.length) {
    return {
      matched: false,
      maxAbsDiff: Infinity,
      mismatchReason: `Trace snapshot count mismatch: expected=${expected.length}, actual=${actual.length}`,
    };
  }
  let maxDiff = 0;

  const cmpNum = (a: number, b: number, label: string): string | null => {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return `Non-finite trace value at ${label}`;
    const d = Math.abs(a - b);
    if (d > maxDiff) maxDiff = d;
    if (d > 1e-12) return `Trace numeric divergence at ${label}: expected=${a}, actual=${b} (diff=${d})`;
    return null;
  };

  for (let s = 0; s < expected.length; s++) {
    const e = expected[s];
    const a = actual[s];
    if (e.sampleIndex !== a.sampleIndex || e.resetCount !== a.resetCount) {
      return {
        matched: false,
        maxAbsDiff: Infinity,
        mismatchReason: `Trace index/reset mismatch at snap[${s}]: expected=(${e.sampleIndex},${e.resetCount}), actual=(${a.sampleIndex},${a.resetCount})`,
      };
    }
    for (const [label, ev, av] of [
      [`snap[${s}].inputL`, e.inputL, a.inputL],
      [`snap[${s}].inputR`, e.inputR, a.inputR],
      [`snap[${s}].outputL`, e.outputL, a.outputL],
      [`snap[${s}].outputR`, e.outputR, a.outputR],
    ] as Array<[string, number, number]>) {
      const err = cmpNum(ev, av, label);
      if (err) return { matched: false, maxAbsDiff: maxDiff, mismatchReason: err };
    }

    if (e.diffusers.length !== a.diffusers.length || e.fdns.length !== a.fdns.length) {
      return {
        matched: false,
        maxAbsDiff: Infinity,
        mismatchReason: `Trace node count mismatch at sample ${e.sampleIndex}`,
      };
    }

    for (let d = 0; d < e.diffusers.length; d++) {
      const ed = e.diffusers[d];
      const ad = a.diffusers[d];
      if (ed.nodeId !== ad.nodeId || ed.stages.length !== ad.stages.length) {
        return { matched: false, maxAbsDiff: Infinity, mismatchReason: `Diffuser node/stage mismatch at sample ${e.sampleIndex}` };
      }
      for (const [k, ev, av] of [
        ['outputL', ed.outputL, ad.outputL],
        ['outputR', ed.outputR, ad.outputR],
      ] as Array<[string, number, number]>) {
        const err = cmpNum(ev, av, `sample[${e.sampleIndex}].diff[${ed.nodeId}].${k}`);
        if (err) return { matched: false, maxAbsDiff: maxDiff, mismatchReason: err };
      }
      for (let k = 0; k < ed.stages.length; k++) {
        const es = ed.stages[k];
        const as = ad.stages[k];
        if (es.ptrLBefore !== as.ptrLBefore || es.ptrLAfter !== as.ptrLAfter || es.ptrRBefore !== as.ptrRBefore || es.ptrRAfter !== as.ptrRAfter) {
          return { matched: false, maxAbsDiff: Infinity, mismatchReason: `Diffuser ptr mismatch at sample ${e.sampleIndex} stage ${k}` };
        }
        const err = cmpNum(es.outL, as.outL, `sample[${e.sampleIndex}].diff[${ed.nodeId}].s${k}.outL`) ??
          cmpNum(es.outR, as.outR, `sample[${e.sampleIndex}].diff[${ed.nodeId}].s${k}.outR`);
        if (err) return { matched: false, maxAbsDiff: maxDiff, mismatchReason: err };
      }
    }

    for (let f = 0; f < e.fdns.length; f++) {
      const ef = e.fdns[f];
      const af = a.fdns[f];
      if (ef.nodeId !== af.nodeId || ef.lines.length !== af.lines.length || ef.effectiveFreeze !== af.effectiveFreeze) {
        return { matched: false, maxAbsDiff: Infinity, mismatchReason: `FDN metadata/freeze mismatch at sample ${e.sampleIndex}` };
      }
      for (let l = 0; l < ef.lines.length; l++) {
        const el = ef.lines[l];
        const al = af.lines[l];
        if (el.writePtrBefore !== al.writePtrBefore || el.writePtrAfter !== al.writePtrAfter || el.intDelayD0 !== al.intDelayD0) {
          return { matched: false, maxAbsDiff: Infinity, mismatchReason: `FDN ptr/d0 mismatch at sample ${e.sampleIndex} line ${l}` };
        }
        for (const [k, ev, av] of [
          ['instantDelaySamples', el.instantDelaySamples, al.instantDelaySamples],
          ['fracMu', el.fracMu, al.fracMu],
          ['modPhaseBefore', el.modPhaseBefore, al.modPhaseBefore],
          ['modPhaseAfter', el.modPhaseAfter, al.modPhaseAfter],
          ['readSample', el.readSample, al.readSample],
          ['absorbedSample', el.absorbedSample, al.absorbedSample],
          ['s1Z1After', el.s1Z1After, al.s1Z1After],
          ['s2Z1After', el.s2Z1After, al.s2Z1After],
          ['matrixOutSample', el.matrixOutSample, al.matrixOutSample],
          ['writtenSampleFloat32', el.writtenSampleFloat32, al.writtenSampleFloat32],
          ['storedEnergyAfter', el.storedEnergyAfter, al.storedEnergyAfter],
        ] as Array<[string, number, number]>) {
          const err = cmpNum(ev, av, `sample[${e.sampleIndex}].fdn.l${l}.${k}`);
          if (err) return { matched: false, maxAbsDiff: maxDiff, mismatchReason: err };
        }
      }
    }
  }

  return { matched: true, maxAbsDiff: maxDiff, mismatchReason: null };
}

/**
 * Loads and validates an exported Reference DSP Package v1.1 completely independently
 * of `signatureSeriesPresets.ts` or any candidate factory.
 */
export function loadAndValidateReferencePackageV1_1(
  files: Map<string, Uint8Array>,
): IndependentPackageValidationReport {
  const errors: string[] = [];
  const manifest = parseJsonFile<PackageV1_1Manifest>(files, 'manifest.json', errors);

  const failEarly = (): IndependentPackageValidationReport => ({
    passed: false,
    packageId: manifest?.packageId ?? null,
    algorithmId: manifest?.algorithmId ?? null,
    algorithmVersion: manifest?.algorithmVersion ?? null,
    packageFormatVersion: manifest?.packageFormatVersion ?? null,
    effectiveConfigDigest: manifest?.effectiveConfigDigest ?? null,
    filesVerifiedCount: 0,
    checks: {
      manifestValid: false,
      allManifestFilesPresentAndHashValid: false,
      crossFileConsistencyValid: false,
      graphRecompileValid: false,
      all14FixturesReproducedBitExact: false,
      allEventTimelinesVerified: false,
      allTracesReproducedExact: false,
    },
    fixtureOutcomes: [],
    errors,
  });

  if (!manifest) return failEarly();

  // 1. Validate manifest metadata
  let manifestValid = true;
  if (manifest.schemaVersion !== 'candles-reference-dsp-v1.1.0') {
    manifestValid = false;
    errors.push(`Unexpected manifest schemaVersion: ${manifest.schemaVersion}`);
  }
  if (manifest.packageFormatVersion !== '1.1.0') {
    manifestValid = false;
    errors.push(`Unexpected packageFormatVersion: ${manifest.packageFormatVersion}`);
  }
  if (!Number.isFinite(manifest.sampleRate) || manifest.sampleRate <= 0) {
    manifestValid = false;
    errors.push(`Invalid sampleRate in manifest: ${manifest.sampleRate}`);
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Object.keys(manifest.files).length === 0) {
    manifestValid = false;
    errors.push('Manifest contains empty or missing file integrity table.');
  }

  // 2. Verify SHA-256 and byteLength of EVERY file listed in manifest
  let allManifestFilesPresentAndHashValid = true;
  let filesVerifiedCount = 0;
  for (const [relPath, entry] of Object.entries(manifest.files ?? {})) {
    const raw = files.get(relPath);
    if (!raw) {
      allManifestFilesPresentAndHashValid = false;
      errors.push(`Manifest lists missing file: ${relPath}`);
      continue;
    }
    if (raw.byteLength !== entry.byteLength) {
      allManifestFilesPresentAndHashValid = false;
      errors.push(`Byte length mismatch for ${relPath}: expected=${entry.byteLength}, actual=${raw.byteLength}`);
    }
    const actualSha = sha256Bytes(raw);
    if (actualSha !== entry.sha256) {
      allManifestFilesPresentAndHashValid = false;
      errors.push(`SHA-256 mismatch for ${relPath}: expected=${entry.sha256}, actual=${actualSha}`);
    } else {
      filesVerifiedCount++;
    }
  }

  // 3. Parse core JSON artifacts
  const graph = parseJsonFile<{ nodes: VisualNodeLike[]; edges: VisualEdgeLike[] }>(files, 'graph.json', errors);
  const graphIr = parseJsonFile<GraphIR>(files, 'graph-ir.json', errors);
  const effectiveConfig = parseJsonFile<any>(files, 'effective-config.json', errors);
  const matrices = parseJsonFile<any>(files, 'matrices.json', errors);
  const delayLayout = parseJsonFile<any>(files, 'delay-layout.json', errors);
  const absorption = parseJsonFile<any>(files, 'absorption.json', errors);
  const modulation = parseJsonFile<any>(files, 'modulation.json', errors);
  const parameterContract = parseJsonFile<any>(files, 'parameter-contract.json', errors);
  const precisionContract = parseJsonFile<any>(files, 'precision-contract.json', errors);
  const resourceInventory = parseJsonFile<any>(files, 'resource-inventory.json', errors);
  const fixtureIndex = parseJsonFile<any>(files, 'fixture-index.json', errors);

  if (
    !graph || !graphIr || !effectiveConfig || !matrices || !delayLayout ||
    !absorption || !modulation || !parameterContract || !precisionContract ||
    !resourceInventory || !fixtureIndex
  ) {
    return {
      ...failEarly(),
      filesVerifiedCount,
      checks: {
        manifestValid,
        allManifestFilesPresentAndHashValid,
        crossFileConsistencyValid: false,
        graphRecompileValid: false,
        all14FixturesReproducedBitExact: false,
        allEventTimelinesVerified: false,
        allTracesReproducedExact: false,
      },
    };
  }

  // 4. Cross-file consistency validation
  let crossFileConsistencyValid = true;
  const checkCross = (cond: boolean, msg: string) => {
    if (!cond) {
      crossFileConsistencyValid = false;
      errors.push(`Cross-file consistency error: ${msg}`);
    }
  };

  checkCross(
    !containsNonFinite(matrices) && !containsNonFinite(absorption) && !containsNonFinite(modulation) && !containsNonFinite(delayLayout),
    'Non-finite numeric value detected in core DSP specification files.',
  );
  checkCross(
    effectiveConfig.effectiveConfigDigest === manifest.effectiveConfigDigest,
    'effectiveConfigDigest in effective-config.json does not match manifest.json.',
  );
  checkCross(
    effectiveConfig.sampleRate === manifest.sampleRate && delayLayout.sampleRate === manifest.sampleRate && fixtureIndex.sampleRate === manifest.sampleRate,
    'Sample rate mismatch across manifest, effective-config, delay-layout, and fixture-index.',
  );
  checkCross(
    precisionContract.algorithmId === manifest.algorithmId && precisionContract.algorithmVersion === manifest.algorithmVersion,
    'Precision contract algorithmId/version mismatch.',
  );

  // Verify ALL 4 matrices (A, B, C, D) dimensions & exact consistency between matrices.json and effective-config.json
  for (const key of ['matrixA', 'matrixB', 'matrixC', 'matrixD'] as const) {
    const m1 = matrices[key];
    const m2 = effectiveConfig.fdn?.[key];
    checkCross(
      Boolean(m1 && m2 && m1.rows * m1.cols === m1.values?.length && deepNumericEqual(m1, m2, 1e-12)),
      `${key} mismatch or invalid dimension between matrices.json and effective-config.json.`,
    );
  }

  // Verify delay layout vs effective-config
  checkCross(
    Array.isArray(delayLayout.fdnLines) &&
      delayLayout.fdnLines.length === effectiveConfig.fdn.dimension &&
      delayLayout.fdnLines.every(
        (l: any, idx: number) =>
          l.nominalDelaySamples === effectiveConfig.fdn.nominalDelaysSamples[idx] &&
          l.capacitySamples === effectiveConfig.fdn.capacitiesSamples[idx],
      ),
    'delay-layout.json FDN delays/capacities diverge from effective-config.json.',
  );

  // Verify absorption & modulation exact match against effective-config
  checkCross(
    deepNumericEqual(absorption, effectiveConfig.fdn.absorption, 1e-12),
    'absorption.json diverges from effective-config.json.',
  );
  checkCross(
    deepNumericEqual(modulation, effectiveConfig.fdn.modulation, 1e-12),
    'modulation.json diverges from effective-config.json.',
  );

  // Verify independent DSP derivation directly from graph.json FDN node parameters!
  const fdnNode = graph.nodes.find((n) => n.type === 'stereoFdn');
  checkCross(Boolean(fdnNode), 'graph.json is missing a stereoFdn node.');
  if (fdnNode) {
    const rawFdnParams: Record<string, any> = {};
    for (const [k, v] of Object.entries(((fdnNode.data as any)?.params ?? {}) as Record<string, any>)) {
      rawFdnParams[k] = v && typeof v === 'object' && 'value' in v ? v.value : v;
    }
    const derivedLayout = resolveStereoFdnLayout(
      rawFdnParams,
      manifest.sampleRate,
      effectiveConfig.memoryProfile,
    );
    const derivedAbs = designFdnAbsorption(derivedLayout.effectiveDelaysSamples, manifest.sampleRate, {
      mode: derivedLayout.absorptionMode,
      topology: derivedLayout.absorptionTopology,
      rt60Sec: derivedLayout.rt60Sec,
      hfDecayRatio: derivedLayout.hfDecayRatio,
      lfDecayRatio: derivedLayout.lfDecayRatio,
      lfCrossoverHz: derivedLayout.lfCrossoverHz,
      hfCrossoverHz: derivedLayout.hfCrossoverHz,
    });

    checkCross(
      deepNumericEqual(derivedLayout.effectiveDelaysSamples, effectiveConfig.fdn.nominalDelaysSamples, 0),
      'FDN nominal delays derived from graph.json diverge from effective-config.json.',
    );
    checkCross(
      deepNumericEqual(derivedLayout.capacitiesSamples, effectiveConfig.fdn.capacitiesSamples, 0),
      'FDN capacities derived from graph.json diverge from effective-config.json.',
    );
    checkCross(
      deepNumericEqual(derivedLayout.matrixA.values, matrices.matrixA.values, 1e-9) &&
        deepNumericEqual(derivedLayout.matrixB.values, matrices.matrixB.values, 1e-9) &&
        deepNumericEqual(derivedLayout.matrixC.values, matrices.matrixC.values, 1e-9) &&
        deepNumericEqual(derivedLayout.matrixD.values, matrices.matrixD.values, 1e-9),
      'Matrices A/B/C/D derived from graph.json diverge from matrices.json.',
    );
    checkCross(
      derivedAbs.lines.length === absorption.lines.length &&
        derivedAbs.lines.every(
          (l, i) =>
            Math.abs(l.sec1.b0 - absorption.lines[i].sec1.b0) < 1e-9 &&
            Math.abs(l.sec1.b1 - absorption.lines[i].sec1.b1) < 1e-9 &&
            Math.abs(l.sec1.a1 - absorption.lines[i].sec1.a1) < 1e-9 &&
            Math.abs(l.sec2.b0 - absorption.lines[i].sec2.b0) < 1e-9 &&
            Math.abs(l.sec2.b1 - absorption.lines[i].sec2.b1) < 1e-9 &&
            Math.abs(l.sec2.a1 - absorption.lines[i].sec2.a1) < 1e-9,
        ),
      'SOS absorption coefficients derived from graph.json diverge from absorption.json.',
    );
    checkCross(
      derivedLayout.modulationPlan.lines.length === modulation.lines.length &&
        derivedLayout.modulationPlan.lines.every(
          (l, i) =>
            l.active === modulation.lines[i].active &&
            Math.abs(l.initialPhaseNorm - modulation.lines[i].initialPhaseNorm) < 1e-7 &&
            l.seed === modulation.lines[i].seed &&
            Math.abs(l.rateHz - modulation.lines[i].rateHz) < 1e-5,
        ),
      'Modulation phases/seeds/rates derived from graph.json diverge from modulation.json.',
    );
  }

  // Check duplicate fixture IDs & exact count = 14
  const seenFixtureIds = new Set<string>();
  const indexFixtures: Array<any> = Array.isArray(fixtureIndex.fixtures) ? fixtureIndex.fixtures : [];
  for (const fx of indexFixtures) {
    if (!fx?.id || seenFixtureIds.has(fx.id)) {
      crossFileConsistencyValid = false;
      errors.push(`Duplicate or empty fixture ID in fixture-index.json: ${String(fx?.id)}`);
    }
    seenFixtureIds.add(fx?.id);
  }
  checkCross(
    indexFixtures.length === 14 && fixtureIndex.fixtureCount === 14,
    `Expected exactly 14 fixtures in fixture-index.json, found ${indexFixtures.length}.`,
  );

  // 5. Recompile Graph IR strictly from graph.json
  const recompiled = compileVisualGraph(graph.nodes, graph.edges, {}, {
    sampleRate: manifest.sampleRate,
    memoryProfile: effectiveConfig.memoryProfile,
    temporalSemantics: effectiveConfig.temporalSemantics,
  });
  let graphRecompileValid = Boolean(recompiled.ok && recompiled.ir);
  if (!recompiled.ok || !recompiled.ir) {
    errors.push(`Independent Graph IR compilation failed: ${recompiled.diagnostics.map((d) => d.message).join('; ')}`);
  } else {
    if (recompiled.ir.signatures.sourceGraphSignature !== graphIr.signatures?.sourceGraphSignature) {
      graphRecompileValid = false;
      errors.push('Recompiled sourceGraphSignature diverges from graph-ir.json.');
    }
    if (recompiled.ir.signatures.scheduleSignature !== graphIr.signatures?.scheduleSignature) {
      graphRecompileValid = false;
      errors.push('Recompiled scheduleSignature diverges from graph-ir.json.');
    }
  }

  // 6. Independently execute ALL 14 fixtures from binary input PCM + event timelines
  const fixtureOutcomes: PackageValidationFixtureOutcome[] = [];
  let all14FixturesReproducedBitExact = graphRecompileValid && indexFixtures.length === 14;
  let allEventTimelinesVerified = true;
  let allTracesReproducedExact = true;

  if (recompiled.ok && recompiled.ir) {
    for (const fxIdx of indexFixtures) {
      const fxErrors: string[] = [];
      const meta = parseJsonFile<FixtureV1_1Metadata>(files, fxIdx.metaFile, fxErrors);
      const inBytes = files.get(fxIdx.inputPcmFile);
      const outBytes = files.get(fxIdx.outputPcmFile);

      if (!meta || !inBytes || !outBytes) {
        fxErrors.push(`Missing meta or binary PCM files for fixture ${fxIdx.id}`);
        all14FixturesReproducedBitExact = false;
        errors.push(...fxErrors);
        fixtureOutcomes.push({
          id: fxIdx.id,
          totalSamples: fxIdx.totalSamples ?? 0,
          passed: false,
          inputSha256Match: false,
          outputSha256Match: false,
          exactBitParityFloat32: false,
          maxAbsError: Infinity,
          rmsError: Infinity,
          onsetParityExact: false,
          eventsVerified: 0,
          eventsMismatched: 0,
          traceVerified: false,
          traceCheckpointsChecked: 0,
          traceMaxAbsDiff: Infinity,
          errors: fxErrors,
        });
        continue;
      }

      if (meta.id !== fxIdx.id) {
        fxErrors.push(`Fixture metadata id "${meta.id}" does not match index id "${fxIdx.id}".`);
      }

      const actualInSha = sha256Bytes(inBytes);
      const inputSha256Match = actualInSha === meta.inputPcmSha256 && actualInSha === fxIdx.inputPcmSha256;
      if (!inputSha256Match) {
        fxErrors.push(`Input PCM SHA-256 mismatch on ${meta.id}.`);
      }

      const decodedIn = decodePlanarFloat32LE(inBytes, meta.totalSamples);
      const decodedRefOut = decodePlanarFloat32LE(outBytes, meta.totalSamples);

      const expectedTrace = meta.traceFile
        ? parseJsonFile<ExecutorTraceFileV1_1>(files, meta.traceFile, fxErrors)
        : null;

      const exec = createCausalExecutor();
      const prep = exec.prepare(recompiled.ir, { enableParamSmoothing: false, telemetryMode: 'offline' });
      if (!prep.ok) {
        exec.dispose();
        fxErrors.push(`Executor prepare failed on ${meta.id}`);
        all14FixturesReproducedBitExact = false;
        errors.push(...fxErrors);
        continue;
      }

      if (expectedTrace && exec.enableReferenceTrace) {
        exec.enableReferenceTrace(expectedTrace.checkpointSamples);
      }

      const actOutL = new Float32Array(meta.totalSamples);
      const actOutR = new Float32Array(meta.totalSamples);
      const sortedEvents = [...meta.events].sort((a, b) => a.sampleIndexApplied - b.sampleIndexApplied);
      let evCursor = 0;
      let eventsVerified = 0;
      let eventsMismatched = 0;

      for (let pos = 0; pos < meta.totalSamples; pos += meta.blockSize) {
        const frames = Math.min(meta.blockSize, meta.totalSamples - pos);

        while (evCursor < sortedEvents.length && sortedEvents[evCursor].sampleIndexApplied <= pos) {
          const ev = sortedEvents[evCursor];
          if (ev.eventType === 'reset') {
            exec.reset();
            eventsVerified++;
          } else if (ev.nodeId && ev.parameter !== null && ev.requestedValue !== null) {
            const res = exec.updateParameter(ev.nodeId, ev.parameter, ev.requestedValue, {
              allowSynchronousResize: false,
            });
            const actualStatus: 'ACCEPTED' | 'REJECTED' = res.applied ? 'ACCEPTED' : 'REJECTED';
            if (actualStatus !== ev.actualStatus || actualStatus !== ev.expectedStatus) {
              eventsMismatched++;
              allEventTimelinesVerified = false;
              fxErrors.push(
                `Event[${ev.eventIndex}] (${ev.parameter}=${ev.requestedValue}) status mismatch on ${meta.id}: recorded=${ev.actualStatus}, expected=${ev.expectedStatus}, got=${actualStatus}`,
              );
            } else {
              eventsVerified++;
            }
          }
          evCursor++;
        }

        exec.processBlock(
          decodedIn.L.subarray(pos, pos + frames),
          decodedIn.R.subarray(pos, pos + frames),
          actOutL.subarray(pos, pos + frames),
          actOutR.subarray(pos, pos + frames),
          frames,
        );
      }

      const actualTraceSnaps =
        expectedTrace && exec.getReferenceTraceSnapshots ? exec.getReferenceTraceSnapshots() : [];
      exec.dispose();

      // Compare reproduced PCM against reference binary output PCM
      const cmp = compareStereoPcm(decodedRefOut.L, decodedRefOut.R, actOutL, actOutR);
      const actualOutBytes = new Uint8Array(outBytes.byteLength);
      const view = new DataView(actualOutBytes.buffer);
      for (let i = 0; i < meta.totalSamples; i++) {
        view.setFloat32(i * 4, Math.fround(actOutL[i]), true);
        view.setFloat32((meta.totalSamples + i) * 4, Math.fround(actOutR[i]), true);
      }
      const actualOutSha = sha256Bytes(actualOutBytes);
      const outputSha256Match =
        actualOutSha === meta.outputPcmSha256 &&
        actualOutSha === fxIdx.outputPcmSha256 &&
        actualOutSha === sha256Bytes(outBytes);

      if (!outputSha256Match || !cmp.exactBitParityFloat32) {
        all14FixturesReproducedBitExact = false;
        fxErrors.push(
          `Output PCM diverged on ${meta.id}: maxAbsError=${cmp.stereo.maxAbsError}, shaMatch=${outputSha256Match}`,
        );
      }

      let traceVerified = true;
      let traceMaxAbsDiff = 0;
      if (expectedTrace) {
        const tCmp = compareTraceSnapshots(expectedTrace.snapshots, actualTraceSnaps);
        traceVerified = tCmp.matched;
        traceMaxAbsDiff = tCmp.maxAbsDiff;
        if (!tCmp.matched) {
          allTracesReproducedExact = false;
          fxErrors.push(`Trace mismatch on ${meta.id}: ${tCmp.mismatchReason}`);
        }
      }

      const fxPassed =
        fxErrors.length === 0 &&
        inputSha256Match &&
        outputSha256Match &&
        cmp.exactBitParityFloat32 &&
        cmp.stereo.onsetParityExact &&
        eventsMismatched === 0 &&
        traceVerified;
      if (!fxPassed) errors.push(...fxErrors);

      fixtureOutcomes.push({
        id: meta.id,
        totalSamples: meta.totalSamples,
        passed: fxPassed,
        inputSha256Match,
        outputSha256Match,
        exactBitParityFloat32: cmp.exactBitParityFloat32,
        maxAbsError: cmp.stereo.maxAbsError,
        rmsError: cmp.stereo.rmsError,
        onsetParityExact: cmp.stereo.onsetParityExact,
        eventsVerified,
        eventsMismatched,
        traceVerified,
        traceCheckpointsChecked: expectedTrace ? expectedTrace.snapshots.length : 0,
        traceMaxAbsDiff,
        errors: fxErrors,
      });
    }
  }

  const checks = {
    manifestValid,
    allManifestFilesPresentAndHashValid,
    crossFileConsistencyValid,
    graphRecompileValid,
    all14FixturesReproducedBitExact,
    allEventTimelinesVerified,
    allTracesReproducedExact,
  };

  return {
    passed: Object.values(checks).every(Boolean) && errors.length === 0,
    packageId: manifest.packageId,
    algorithmId: manifest.algorithmId,
    algorithmVersion: manifest.algorithmVersion,
    packageFormatVersion: manifest.packageFormatVersion,
    effectiveConfigDigest: manifest.effectiveConfigDigest,
    filesVerifiedCount,
    checks,
    fixtureOutcomes,
    errors,
  };
}

export interface CorruptionTestCaseResult {
  caseId: string;
  description: string;
  detected: boolean;
  errorCount: number;
  sampleError: string | null;
}

/**
 * Runs all 12 mandatory individual corruption tests (M3.5.2 Part D) against a valid
 * Reference DSP Package v1.1 file map, verifying that EVERY corruption is caught
 * even when manifest hashes are updated to simulate sophisticated tampering.
 */
export function runPackageCorruptionSuite(
  cleanFiles: Map<string, Uint8Array>,
): { allDetected: boolean; totalCases: number; detectedCount: number; results: CorruptionTestCaseResult[] } {
  const cloneFiles = () => {
    const m = new Map<string, Uint8Array>();
    for (const [k, v] of cleanFiles.entries()) {
      m.set(k, new Uint8Array(v));
    }
    return m;
  };

  const resignManifestHash = (files: Map<string, Uint8Array>, relPath: string) => {
    const manifest = JSON.parse(decodeUtf8(files.get('manifest.json')!)) as PackageV1_1Manifest;
    const raw = files.get(relPath)!;
    if (manifest.files[relPath]) {
      manifest.files[relPath].sha256 = sha256Bytes(raw);
      manifest.files[relPath].byteLength = raw.byteLength;
    }
    files.set('manifest.json', new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`));
  };

  const cases: Array<{ id: string; desc: string; mutate: (f: Map<string, Uint8Array>) => void }> = [
    {
      id: 'C01_corrupt_input_pcm_sample',
      desc: 'Flip 1 float32 sample in F04 input binary PCM (even with manifest re-signed)',
      mutate: (f) => {
        const p = 'fixtures/F04_center_impulse.in.f32le.bin';
        const b = f.get(p)!;
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        v.setFloat32(0, v.getFloat32(0, true) + 0.01, true);
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C02_corrupt_output_pcm_sample',
      desc: 'Flip 1 float32 sample in F04 output binary PCM (even with manifest re-signed)',
      mutate: (f) => {
        const p = 'fixtures/F04_center_impulse.out.f32le.bin';
        const b = f.get(p)!;
        const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
        v.setFloat32(100 * 4, v.getFloat32(100 * 4, true) + 1e-4, true);
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C03_corrupt_matrix_B',
      desc: 'Perturb 1 entry of injection matrix B in matrices.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'matrices.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.matrixB.values[0] += 0.05;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C04_corrupt_matrix_D',
      desc: 'Perturb 1 entry of feedthrough matrix D in matrices.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'matrices.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.matrixD.values[0] = 0.25;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C05_corrupt_delay_length',
      desc: 'Alter line 0 nominalDelaySamples in delay-layout.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'delay-layout.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.fdnLines[0].nominalDelaySamples += 1;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C06_corrupt_absorption_coeff',
      desc: 'Alter line 0 sec1.b0 in absorption.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'absorption.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.lines[0].sec1.b0 += 1e-3;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C07_corrupt_initial_phase',
      desc: 'Alter active line 2 initialPhaseNorm in modulation.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'modulation.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.lines[2].initialPhaseNorm = (obj.lines[2].initialPhaseNorm + 0.1) % 1;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C08_corrupt_modulation_seed',
      desc: 'Alter line 2 seed in modulation.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'modulation.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.lines[2].seed += 1;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C09_corrupt_automation_event',
      desc: 'Alter requestedValue of F10 automation event in F10 meta (manifest re-signed)',
      mutate: (f) => {
        const p = 'fixtures/F10_decay_automation.meta.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.events[0].requestedValue = 4.2;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C10_corrupt_trace_checkpoint',
      desc: 'Alter 1 FDN line readSample in traces/F04_center_impulse.trace.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'traces/F04_center_impulse.trace.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.snapshots[0].fdns[0].lines[0].readSample += 1e-4;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
    {
      id: 'C11_corrupt_manifest_sha256',
      desc: 'Corrupt SHA-256 digest of graph.json in manifest.json',
      mutate: (f) => {
        const p = 'manifest.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!)) as PackageV1_1Manifest;
        const old = obj.files['graph.json'].sha256;
        obj.files['graph.json'].sha256 = (old[0] === '0' ? '1' : '0') + old.slice(1);
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
      },
    },
    {
      id: 'C12_duplicate_fixture_id',
      desc: 'Duplicate fixture ID in fixture-index.json (manifest re-signed)',
      mutate: (f) => {
        const p = 'fixture-index.json';
        const obj = JSON.parse(decodeUtf8(f.get(p)!));
        obj.fixtures[1].id = obj.fixtures[0].id;
        f.set(p, new TextEncoder().encode(`${JSON.stringify(obj, null, 2)}\n`));
        resignManifestHash(f, p);
      },
    },
  ];

  const results: CorruptionTestCaseResult[] = [];
  for (const tc of cases) {
    const mutated = cloneFiles();
    tc.mutate(mutated);
    const val = loadAndValidateReferencePackageV1_1(mutated);
    results.push({
      caseId: tc.id,
      description: tc.desc,
      detected: !val.passed,
      errorCount: val.errors.length,
      sampleError: val.errors[0] ?? null,
    });
  }

  const detectedCount = results.filter((r) => r.detected).length;
  return {
    allDetected: detectedCount === cases.length,
    totalCases: cases.length,
    detectedCount,
    results,
  };
}

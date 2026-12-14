/**
 * Honest Qualification Gate Validator & Canonical Preset Hasher — Candles M3.5 (M3.5.0-A & M3.5.0-I)
 *
 * Pure TypeScript (Node-free core + safe JSON string/object validation so it runs in both CLI & tests).
 *
 * Rules (M3.5.0-A):
 *   - NEVER returns hardcoded 'PASS'!
 *   - Requires report presence, valid JSON/schema, valid provenance/revision match,
 *     exact expected baseline count, zero failures, and verified bit-exact execution.
 *   - Returns explicit honest status: 'PASS' | 'FAIL' | 'NOT_RUN' | 'BLOCKED' | 'INDETERMINATE'.
 */

export type QualificationGateStatus =
  | 'PASS'
  | 'FAIL'
  | 'NOT_RUN'
  | 'BLOCKED'
  | 'INDETERMINATE';

export interface BaselineGateEvaluation {
  status: QualificationGateStatus;
  reason: string;
  verifiedCount: number;
  expectedCount: number;
  failedCount: number;
  bitExactPerformed: boolean;
  revisionStatus: 'MATCHED' | 'MISMATCH' | 'UNAVAILABLE_NO_GIT' | 'MISSING';
}

export interface BaselineArtifactLike {
  milestone?: unknown;
  baselineId?: unknown;
  overallStatus?: unknown;
  status?: unknown;
  provenance?: {
    commitSha?: unknown;
    gitMetadataAvailable?: unknown;
  };
  commitSha?: unknown;
  summary?: {
    totalPresets?: unknown;
    bitExactCount?: unknown;
    failedCount?: unknown;
    failureCount?: unknown;
    regressionCount?: unknown;
  };
  totalPresets?: unknown;
  presetCount?: unknown;
  bitExactCount?: unknown;
  failedCount?: unknown;
  failureCount?: unknown;
  regressionCount?: unknown;
  presets?: unknown;
}

/**
 * Evaluates a baseline verification artifact strictly without ever defaulting to PASS.
 */
export function evaluateBaselineGate(options: {
  rawJsonOrObject: string | BaselineArtifactLike | null | undefined;
  expectedCount: number;
  expectedCommitSha?: string | null;
  requireBitExact?: boolean;
}): BaselineGateEvaluation {
  const { rawJsonOrObject, expectedCount, expectedCommitSha, requireBitExact = true } = options;

  if (rawJsonOrObject === null || rawJsonOrObject === undefined) {
    return {
      status: 'NOT_RUN',
      reason: 'Baseline verification artifact is missing (not run).',
      verifiedCount: 0,
      expectedCount,
      failedCount: 0,
      bitExactPerformed: false,
      revisionStatus: 'MISSING',
    };
  }

  let data: BaselineArtifactLike;
  if (typeof rawJsonOrObject === 'string') {
    try {
      const parsed = JSON.parse(rawJsonOrObject);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
          status: 'FAIL',
          reason: 'Baseline verification artifact is corrupted (root is not a JSON object).',
          verifiedCount: 0,
          expectedCount,
          failedCount: expectedCount,
          bitExactPerformed: false,
          revisionStatus: 'MISSING',
        };
      }
      data = parsed as BaselineArtifactLike;
    } catch (err) {
      return {
        status: 'FAIL',
        reason: `Baseline verification artifact JSON is corrupted: ${err instanceof Error ? err.message : String(err)}`,
        verifiedCount: 0,
        expectedCount,
        failedCount: expectedCount,
        bitExactPerformed: false,
        revisionStatus: 'MISSING',
      };
    }
  } else if (typeof rawJsonOrObject === 'object' && !Array.isArray(rawJsonOrObject)) {
    data = rawJsonOrObject;
  } else {
    return {
      status: 'FAIL',
      reason: 'Baseline verification artifact has invalid type.',
      verifiedCount: 0,
      expectedCount,
      failedCount: expectedCount,
      bitExactPerformed: false,
      revisionStatus: 'MISSING',
    };
  }

  // Extract counts strictly — NEVER default missing numbers to expectedCount!
  const summary = data.summary && typeof data.summary === 'object' ? data.summary : null;
  const totalRaw =
    summary?.totalPresets ?? data.totalPresets ?? data.presetCount ?? (Array.isArray(data.presets) ? data.presets.length : undefined);
  const bitExactRaw = summary?.bitExactCount ?? data.bitExactCount;
  const failedRaw =
    summary?.failedCount ??
    summary?.failureCount ??
    summary?.regressionCount ?? // Legacy golden verifier uses this field.
    data.failedCount ??
    data.failureCount ??
    data.regressionCount;

  if (
    typeof totalRaw !== 'number' ||
    !Number.isInteger(totalRaw) ||
    typeof bitExactRaw !== 'number' ||
    !Number.isInteger(bitExactRaw) ||
    typeof failedRaw !== 'number' ||
    !Number.isInteger(failedRaw) ||
    totalRaw < 0 || bitExactRaw < 0 || failedRaw < 0 ||
    bitExactRaw > totalRaw || failedRaw > totalRaw
  ) {
    return {
      status: 'FAIL',
      reason: 'Baseline artifact schema invalid: missing integer totalPresets, bitExactCount, or failedCount.',
      verifiedCount: typeof bitExactRaw === 'number' ? bitExactRaw : 0,
      expectedCount,
      failedCount: typeof failedRaw === 'number' ? failedRaw : expectedCount,
      bitExactPerformed: false,
      revisionStatus: 'MISSING',
    };
  }

  // Check provenance / commit revision match when real git SHA is expected
  const reportCommit =
    typeof data.provenance?.commitSha === 'string'
      ? data.provenance.commitSha
      : typeof data.commitSha === 'string'
        ? data.commitSha
        : null;

  let revisionStatus: BaselineGateEvaluation['revisionStatus'] = 'MISSING';
  const expectedRealGit =
    typeof expectedCommitSha === 'string' &&
    expectedCommitSha.length >= 7 &&
    expectedCommitSha !== 'unavailable_no_git_in_sandbox';
  const reportRealGit =
    typeof reportCommit === 'string' &&
    reportCommit.length >= 7 &&
    reportCommit !== 'unavailable_no_git_in_sandbox';

  if (expectedRealGit) {
    if (!reportRealGit) {
      return {
        status: 'INDETERMINATE',
        reason: `Baseline artifact lacks matching git provenance (expected commit ${expectedCommitSha.slice(0, 10)}, found "${reportCommit ?? 'none'}").`,
        verifiedCount: bitExactRaw,
        expectedCount,
        failedCount: failedRaw,
        bitExactPerformed: bitExactRaw > 0,
        revisionStatus: 'MISSING',
      };
    }
    if (reportCommit !== expectedCommitSha) {
      return {
        status: 'FAIL',
        reason: `Baseline artifact belongs to a different revision (expected ${expectedCommitSha.slice(0, 10)}, artifact has ${reportCommit.slice(0, 10)}).`,
        verifiedCount: bitExactRaw,
        expectedCount,
        failedCount: failedRaw,
        bitExactPerformed: bitExactRaw > 0,
        revisionStatus: 'MISMATCH',
      };
    }
    revisionStatus = 'MATCHED';
  } else if (reportCommit === 'unavailable_no_git_in_sandbox' || expectedCommitSha === 'unavailable_no_git_in_sandbox') {
    revisionStatus = 'UNAVAILABLE_NO_GIT';
  } else if (reportRealGit) {
    revisionStatus = 'MATCHED';
  }

  // Check explicit overall status if present
  const reportedStatus = data.overallStatus ?? data.status;
  if (reportedStatus !== undefined && reportedStatus !== 'PASS') {
    return {
      status: 'FAIL',
      reason: `Baseline artifact reported non-PASS status "${String(reportedStatus)}".`,
      verifiedCount: bitExactRaw,
      expectedCount,
      failedCount: failedRaw,
      bitExactPerformed: bitExactRaw > 0,
      revisionStatus,
    };
  }

  if (failedRaw > 0) {
    return {
      status: 'FAIL',
      reason: `Baseline verification reported ${failedRaw} failure(s).`,
      verifiedCount: bitExactRaw,
      expectedCount,
      failedCount: failedRaw,
      bitExactPerformed: bitExactRaw > 0,
      revisionStatus,
    };
  }

  if (totalRaw !== expectedCount) {
    return {
      status: 'FAIL',
      reason: `Baseline preset count mismatch: expected ${expectedCount}, verified ${totalRaw}.`,
      verifiedCount: bitExactRaw,
      expectedCount,
      failedCount: failedRaw,
      bitExactPerformed: bitExactRaw > 0,
      revisionStatus,
    };
  }

  if (requireBitExact && bitExactRaw !== expectedCount) {
    return {
      status: 'FAIL',
      reason: `Bit-exact baseline verification incomplete: ${bitExactRaw}/${expectedCount} bit-exact.`,
      verifiedCount: bitExactRaw,
      expectedCount,
      failedCount: failedRaw,
      bitExactPerformed: bitExactRaw > 0,
      revisionStatus,
    };
  }

  return {
    status: 'PASS',
    reason: `Verified ${bitExactRaw}/${expectedCount} bit-exact baselines with 0 failures.`,
    verifiedCount: bitExactRaw,
    expectedCount,
    failedCount: 0,
    bitExactPerformed: true,
    revisionStatus,
  };
}

/**
 * Deterministic canonical JSON stringification (lexicographically sorted object keys).
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

/**
 * Pure-JS deterministic 64-bit FNV-1a + Murmur-style dual-lane 128-bit hex digest
 * (runs identically in browser, Web Worker, and Node.js without needing node:crypto!).
 */
export function computeDeterministicDigestHex(input: string): string {
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  let h3 = 0x9e3779b9 >>> 0;
  let h4 = 0x85ebca6b >>> 0;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x85ebca6b) >>> 0;
    h3 = Math.imul((h3 ^ c) + (h1 >>> 7), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0x27d4eb2f) >>> 0;
  }
  // Final avalanche mix
  const mix = (x: number) => {
    let v = x >>> 0;
    v ^= v >>> 16;
    v = Math.imul(v, 0x85ebca6b) >>> 0;
    v ^= v >>> 13;
    v = Math.imul(v, 0xc2b2ae35) >>> 0;
    v ^= v >>> 16;
    return (v >>> 0).toString(16).padStart(8, '0');
  };
  return `${mix(h1 ^ h4)}${mix(h2 ^ h3)}${mix(h3 ^ h1)}${mix(h4 ^ h2)}`;
}

/**
 * Extracts a canonical DSP fingerprint for any visual preset (nodes, types, param values, edges)
 * independent of UI coordinates/labels so silent DSP mutations are detected immediately!
 */
export function computePresetCanonicalFingerprint(preset: {
  id: string;
  nodes: ReadonlyArray<{ id: string; type?: string; data?: { params?: Record<string, any> } }>;
  edges: ReadonlyArray<{ source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }>;
}): { digest: string; nodeCount: number; edgeCount: number } {
  const canonicalNodes = [...preset.nodes]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((n) => {
      const rawParams = n.data?.params ?? {};
      const paramValues: Record<string, unknown> = {};
      for (const k of Object.keys(rawParams).sort()) {
        const entry = rawParams[k];
        paramValues[k] = entry && typeof entry === 'object' && 'value' in entry ? entry.value : entry;
      }
      return { id: n.id, type: n.type ?? '', params: paramValues };
    });

  const canonicalEdges = [...preset.edges]
    .map((e) => ({
      s: e.source,
      sh: e.sourceHandle ?? 'out-1',
      t: e.target,
      th: e.targetHandle ?? 'in-1',
    }))
    .sort((a, b) => `${a.s}:${a.sh}->${a.t}:${a.th}`.localeCompare(`${b.s}:${b.sh}->${b.t}:${b.th}`));

  const serialized = canonicalStringify({ id: preset.id, nodes: canonicalNodes, edges: canonicalEdges });
  return {
    digest: computeDeterministicDigestHex(serialized),
    nodeCount: canonicalNodes.length,
    edgeCount: canonicalEdges.length,
  };
}

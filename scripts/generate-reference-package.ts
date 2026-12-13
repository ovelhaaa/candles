/**
 * Reference DSP Package Generator & Validator CLI — Candles M3.5 (M3.5.49–M3.5.56, M3.5.75)
 *
 * Generates and validates:
 *   reference/signature/v1/
 *     manifest.json, graph.json, graph-ir.json, effective-config.json, matrices.json,
 *     delay-layout.json, absorption.json, modulation.json, parameter-contract.json,
 *     resource-inventory.json, fixtures/F01..F14.json, metrics/float32-parity.json, README.md
 *   docs/COMPACT_SIGNATURE_DSP_SPEC.md (auto-synced to compiled effective config!)
 *   reports/m3_5_reference_package_validation.json
 */

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { getSignatureSeriesCandidateById } from '../src/config/signatureSeriesPresets';
import {
  buildSignatureReferencePackage,
  renderCompactSignatureDspSpecMarkdown,
  validateReferencePackageRoundTrip,
} from '../src/dsp/reference/signatureReference';

function getProvenance() {
  try {
    const sha = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    const branch = execSync('git rev-parse --abbrev-ref HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return { gitMetadataAvailable: true, commitSha: sha, branch };
  } catch {
    return { gitMetadataAvailable: false, commitSha: 'unavailable_no_git_in_sandbox', branch: null };
  }
}

const candidate = getSignatureSeriesCandidateById('sig-v1-selective');
if (!candidate) {
  throw new Error('Primary reference candidate "sig-v1-selective" not found.');
}

const provenance = getProvenance();
const pkg = buildSignatureReferencePackage(candidate, provenance, {
  sampleRate: 48000,
  blockSize: 128,
  includeLongStress: false,
});

const validation = validateReferencePackageRoundTrip(pkg, candidate);
const specMd = renderCompactSignatureDspSpecMarkdown(pkg);

const OUT_DIR = path.resolve(process.cwd(), 'reference/signature/v1');
const FIXTURES_DIR = path.join(OUT_DIR, 'fixtures');
const METRICS_DIR = path.join(OUT_DIR, 'metrics');
const REPORTS_DIR = path.resolve(process.cwd(), 'reports');
const DOCS_DIR = path.resolve(process.cwd(), 'docs');

fs.mkdirSync(FIXTURES_DIR, { recursive: true });
fs.mkdirSync(METRICS_DIR, { recursive: true });
fs.mkdirSync(REPORTS_DIR, { recursive: true });
fs.mkdirSync(DOCS_DIR, { recursive: true });

const writeJson = (filePath: string, data: unknown) => {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

writeJson(path.join(OUT_DIR, 'manifest.json'), pkg.manifest);
writeJson(path.join(OUT_DIR, 'graph.json'), pkg.graph);
writeJson(path.join(OUT_DIR, 'graph-ir.json'), pkg.graphIr);
writeJson(path.join(OUT_DIR, 'effective-config.json'), pkg.effectiveConfig);
writeJson(path.join(OUT_DIR, 'matrices.json'), pkg.matrices);
writeJson(path.join(OUT_DIR, 'delay-layout.json'), pkg.delayLayout);
writeJson(path.join(OUT_DIR, 'absorption.json'), pkg.absorption);
writeJson(path.join(OUT_DIR, 'modulation.json'), pkg.modulation);
writeJson(path.join(OUT_DIR, 'parameter-contract.json'), pkg.parameterContract);
writeJson(path.join(OUT_DIR, 'resource-inventory.json'), pkg.resourceInventory);

for (const fix of pkg.fixtures) {
  writeJson(path.join(FIXTURES_DIR, `${fix.id}.json`), fix);
}
writeJson(path.join(FIXTURES_DIR, 'index.json'), {
  schemaVersion: pkg.manifest.schemaVersion,
  candidateId: candidate.id,
  fixtureCount: pkg.fixtures.length,
  fixturesDigest: pkg.manifest.digests.fixturesDigest,
  fixtures: pkg.fixtures.map((f) => ({
    id: f.id,
    name: f.name,
    totalSamples: f.totalSamples,
    outputDigestHex: f.outputDigestHex,
    peakL: f.peakL,
    peakR: f.peakR,
    nonFiniteCount: f.nonFiniteCount,
    faultCount: f.faultCount,
  })),
});

writeJson(path.join(METRICS_DIR, 'float32-parity.json'), {
  schemaVersion: pkg.manifest.schemaVersion,
  candidateId: candidate.id,
  checks: pkg.float32PrecisionCheck,
});

const readmeMd = `# Candles Signature Reference DSP Package (\`v1\`)

- **Candidate:** \`${pkg.manifest.packageId}\` (${candidate.name})
- **Effective Config Digest:** \`${pkg.manifest.digests.effectiveConfigDigest}\`
- **Extraction Tap:** \`${pkg.effectiveConfig.fdn.extractionTapPosition}\`
- **Total Delay RAM:** \`${pkg.resourceInventory.delayRamBytes} B\` (\`${pkg.resourceInventory.delayRamKiB} KiB\`)
- **Listening Status:** \`${pkg.manifest.listeningStatus}\`

## Files
- \`manifest.json\` — Schema, provenance, versions, and canonical SHA/digest map.
- \`graph.json\` & \`graph-ir.json\` — Canonical visual graph and compiled Graph IR v2.
- \`effective-config.json\` — Exact compiled delays, capacities, gains, SOS coefficients, modulation plan, smoothing, and step-by-step processing order.
- \`matrices.json\` — Exact row-major \`A\`, \`B\`, \`C\`, \`D\`, provable \`sigma_max(A)\` upper bound, and Hadamard fast-path spec.
- \`delay-layout.json\` — Exact sample lengths, guard/headroom samples, and contiguous offset layout for static C++ allocation.
- \`absorption.json\` — Per-line cascaded 1st-order DF2T SOS coefficients and stability bounds.
- \`modulation.json\` — Selective 2-longest-lines cubic modulation spec, rates, phases, PRNG seeds, and LUT recommendations.
- \`parameter-contract.json\` — Common musical control contract (\`mix\`, \`decay\`, \`damping\`, \`bassDecay\`, \`diffusion\`, \`modAmount\`, \`modRate\`, \`stereoWidth\`, \`size\`, \`preDelay\`, \`freeze\`).
- \`resource-inventory.json\` — Separated Delay RAM, Instance RAM, Shared LUT RAM, Flash ROM, Scratch, I/O, Stack, and STM32H743/RP2350/ESP32-S3/ESP32-P4 profiles (silicon timing unmeasured).
- \`fixtures/F01..F14.json\` — 14 reproducible audio fixtures including internal FDN state checkpoints on \`F04_center_impulse\`.
- \`metrics/float32-parity.json\` — Float32 core emulation vs Float64 reference precision bounds.

See \`docs/COMPACT_SIGNATURE_DSP_SPEC.md\` and \`docs/SIGNATURE_CPP_PROTOTYPE_PLAN.md\` for full equations and C++ API guidance.
`;
fs.writeFileSync(path.join(OUT_DIR, 'README.md'), readmeMd, 'utf8');

// Auto-update docs/COMPACT_SIGNATURE_DSP_SPEC.md from compiled package!
fs.writeFileSync(path.join(DOCS_DIR, 'COMPACT_SIGNATURE_DSP_SPEC.md'), specMd, 'utf8');

writeJson(path.join(REPORTS_DIR, 'm3_5_reference_package_validation.json'), {
  milestone: 'M3.5',
  report: 'reference_package_validation',
  provenance: { ...provenance, timestampIso: new Date().toISOString(), sampleRate: 48000, blockSize: 128 },
  packageId: pkg.manifest.packageId,
  digests: pkg.manifest.digests,
  fixtureCount: pkg.fixtures.length,
  extractionTapPosition: pkg.effectiveConfig.fdn.extractionTapPosition,
  specSynced: true,
  roundTripValidation: validation,
  float32Parity: pkg.float32PrecisionCheck,
  status: validation.passed ? 'PASS' : 'FAIL',
});

console.log(
  `[M3.5] Generated reference/signature/v1/ (${pkg.fixtures.length} fixtures, digest=${pkg.manifest.digests.effectiveConfigDigest}, roundTrip=${validation.passed ? 'PASS' : 'FAIL'})`,
);
if (!validation.passed) {
  console.error('[M3.5] Reference package validation errors:', validation.errors);
  process.exit(1);
}

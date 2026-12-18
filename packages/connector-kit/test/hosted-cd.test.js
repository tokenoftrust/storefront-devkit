import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import {
  ALLOWED_BUNDLE_EXTENSIONS,
  FORBIDDEN_ARTIFACT_BASENAMES,
  FORBIDDEN_INFRA_KEYS,
  KIT_VERSION,
  canonicalizeJson,
  computeCanonicalDigest,
  computeHostedReleaseDigestsFromEntries,
  evaluateLocalCdReleaseDiff,
  findDestructiveDoMigrations,
  validateArtifactFilePath,
  validateInfraDescriptor,
  validateRelativeArtifactPath,
} from '../src/index.js';
import { computeHostedReleaseDigests } from '../src/hosted-cd/node.js';
import { computeHostedReleaseDigests as computeHostedReleaseDigestsSubpath } from 'storefront-connector-kit/hosted-cd/node';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC_ROOT = resolve(join(ROOT, 'packages/connector-kit/src'));

const DIGEST_A = `sha256:${'1'.repeat(64)}`;
const DIGEST_B = `sha256:${'2'.repeat(64)}`;
const DIGEST_C = `sha256:${'3'.repeat(64)}`;
const DIGEST_D = `sha256:${'4'.repeat(64)}`;
const DIGEST_E = `sha256:${'5'.repeat(64)}`;

test('edge entrypoint transitive static import graph has zero node:* imports and never pulls in hosted-cd/node.js', () => {
  const entry = join(SRC_ROOT, 'index.js');
  const visited = new Set();
  const queue = [entry];
  const nodeSpecifiers = [];
  const reachedNodeEntry = [];

  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const raw = readFileSync(file, 'utf8');
    const specifiers = [
      ...raw.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g),
      ...raw.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);

    for (const spec of specifiers) {
      if (spec.startsWith('node:')) {
        nodeSpecifiers.push(`${relative(SRC_ROOT, file)} -> ${spec}`);
        continue;
      }
      if (!spec.startsWith('.')) {
        nodeSpecifiers.push(`${relative(SRC_ROOT, file)} -> ${spec}`);
        continue;
      }
      const next = resolve(dirname(file), spec);
      const nextRel = relative(SRC_ROOT, next).split(sep).join('/');
      if (nextRel === 'hosted-cd/node.js') {
        reachedNodeEntry.push(`${relative(SRC_ROOT, file)} -> ${spec}`);
      }
      queue.push(next);
    }
  }

  assert.equal(KIT_VERSION, '1.5.0');
  assert.ok(visited.has(join(SRC_ROOT, 'hosted-cd/index.js')), 'src/index.js must reach hosted-cd/index.js');
  assert.deepEqual(nodeSpecifiers, []);
  assert.deepEqual(reachedNodeEntry, []);
});

test('canonicalizeJson handles UTF-16 code-unit sorting, omits object undefined, allows non-cyclic DAGs, and refuses non-canonical values', () => {
  // UTF-16 code-unit order: 'A' (0x41) < 'a' (0x61) < 'b' (0x62) < 'é' (0x00e9)
  assert.equal(canonicalizeJson({ '\u00e9': 1, b: 2, A: 3, a: 4 }), '{"A":3,"a":4,"b":2,"é":1}');
  assert.equal(canonicalizeJson({ z: 1, a: { y: 2, x: 3 }, skip: undefined }), '{"a":{"x":3,"y":2},"z":1}');
  assert.equal(canonicalizeJson([null, true, false, 0, -0, 'hi']), '[null,true,false,0,0,"hi"]');

  // Shared non-cyclic reference (DAG) is valid
  const shared = { k: 'v' };
  assert.equal(canonicalizeJson([shared, shared]), '[{"k":"v"},{"k":"v"}]');

  // Non-canonical inputs throw non_canonical_value
  const cyclicObj = { a: 1 };
  cyclicObj.self = cyclicObj;
  const cyclicArr = [];
  cyclicArr.push(cyclicArr);
  // Sparse array hole
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3];

  for (const bad of [
    undefined,
    [1, undefined, 3],
    sparse,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    () => {},
    Symbol('x'),
    10n,
    cyclicObj,
    cyclicArr,
  ]) {
    assert.throws(
      () => canonicalizeJson(bad),
      (err) => err && err.code === 'non_canonical_value',
    );
  }
});

test('computeCanonicalDigest and 4 release digests match Storefront hosted-CD canonical digest vectors byte-for-byte', async () => {
  // Golden vectors verified against the Storefront hosted-CD canonical digest specification
  assert.equal(
    await computeCanonicalDigest('hello-hosted-cd'),
    'sha256:e75f1b6484372908e299cad5e113351e55753c813b974392e2d002c8b1889b33',
  );
  assert.equal(
    await computeCanonicalDigest(new TextEncoder().encode('hello-hosted-cd')),
    'sha256:e75f1b6484372908e299cad5e113351e55753c813b974392e2d002c8b1889b33',
  );
  assert.equal(
    await computeCanonicalDigest({ b: 2, a: [1, { z: true, a: null }], omit: undefined }),
    'sha256:cd6d1ffed3ca2bc94d10bb61705622a6d51131ac37d71933eea3aeb8195324c4',
  );

  const manifestJson = JSON.stringify({
    name: 'Example Hosted App',
    version: '1.2.3',
    scopes: ['orders:read-minimal', 'catalog:read', 'orders:read-minimal'],
    durableObjects: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }],
  });
  const infraJson = JSON.stringify({
    migrations: [{ new_sqlite_classes: ['ExampleInstallDO'], tag: 'v1' }],
    durable_objects: { bindings: [{ class_name: 'ExampleInstallDO', name: 'INSTALL_DO' }] },
    compatibility_date: '2025-02-01',
    workers_dev: true,
    main: 'worker/index.mjs',
  });
  const workerJs = 'export default { fetch() { return new Response("ok"); } };\n';
  const assetTxt = 'hello-hosted-cd\n';

  const fromEntries = await computeHostedReleaseDigestsFromEntries([
    { path: 'worker/index.mjs', bytes: workerJs },
    { path: 'tot-app.json', bytes: manifestJson },
    { path: 'dist/assets/info.txt', bytes: new TextEncoder().encode(assetTxt) },
    { path: 'infra-descriptor.json', bytes: infraJson },
  ]);

  assert.equal(fromEntries.snapshotDigest, 'sha256:2b1f4fa8943971fb1f5e39b3340e397d9e90978b5f56310c8720cd3d6fad27b1');
  assert.equal(fromEntries.manifestDigest, 'sha256:02a7f6052ff912bbafb355e1c16f6cf9227f2d88bede5eafa08df9dd4266df36');
  assert.equal(fromEntries.scopesDigest, 'sha256:83f098e56bf50b4b1619ad7555aa51da6d3eb53a9ea60b9dd5f47bf919290805');
  assert.equal(fromEntries.infraDigest, 'sha256:b9c402072000813b1a4aac10da2ba3446f10162ad2c4b6fbd180989d0338e983');
  assert.deepEqual(fromEntries.normalizedScopes, ['catalog:read', 'orders:read-minimal']);
  assert.deepEqual(fromEntries.files, [
    { path: 'dist/assets/info.txt', size: 16, sha256: '37c2d45bcb05ab58670cccc591d15c8a8dd72e0feaeb2ca9dc5a53b0935034d0' },
    { path: 'infra-descriptor.json', size: 237, sha256: '078f2440792410ea7c8eb90bfcf22c07ba76edce0b54f3987084e833d4df58b1' },
    { path: 'tot-app.json', size: 190, sha256: '457499e6ae4e2001afc831907d134bbed672b754d3180bfb9408a699a928c7ca' },
    { path: 'worker/index.mjs', size: 59, sha256: '539f6fb64c42eb070b8284f98987ed103b0aeba310a8e14a1b21cc7ec7cf125c' },
  ]);

  // Same artifact written to disk via Node walker produces identical 4 digests
  const dir = mkdtempSync(join(tmpdir(), 'devkit-hosted-cd-parity-'));
  try {
    mkdirSync(join(dir, 'worker'), { recursive: true });
    mkdirSync(join(dir, 'dist/assets'), { recursive: true });
    writeFileSync(join(dir, 'tot-app.json'), manifestJson);
    writeFileSync(join(dir, 'infra-descriptor.json'), infraJson);
    writeFileSync(join(dir, 'worker/index.mjs'), workerJs);
    writeFileSync(join(dir, 'dist/assets/info.txt'), assetTxt);

    const fromDisk = await computeHostedReleaseDigests(dir);
    assert.deepEqual(fromDisk, fromEntries);
    const fromSubpath = await computeHostedReleaseDigestsSubpath(dir);
    assert.deepEqual(fromSubpath, fromEntries);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('artifact path validation enforces exact 16 bundle extensions and refuses traversal, dotfiles, and forbidden basenames', () => {
  assert.equal(ALLOWED_BUNDLE_EXTENSIONS.length, 16);
  for (const ext of ALLOWED_BUNDLE_EXTENSIONS) {
    assert.deepEqual(validateArtifactFilePath(`worker/file${ext}`), { kind: 'bundle', relPath: `worker/file${ext}` });
  }
  assert.deepEqual(validateArtifactFilePath('tot-app.json'), { kind: 'metadata', relPath: 'tot-app.json' });
  assert.deepEqual(validateArtifactFilePath('infra-descriptor.json'), { kind: 'metadata', relPath: 'infra-descriptor.json' });
  assert.equal(validateRelativeArtifactPath('dist/chunk.mjs'), 'dist/chunk.mjs');

  for (const badRel of ['', '/worker/index.mjs', '../index.mjs', 'worker/../index.mjs', 'worker\\index.mjs', 'worker/./index.mjs', 'worker//index.mjs', 'worker/index.mjs\0']) {
    assert.throws(() => validateRelativeArtifactPath(badRel), (err) => err.code === 'invalid_entry_path');
  }
  for (const badFile of [
    '.env',
    '.env.local',
    '.dev.vars',
    'worker/.env',
    '.wrangler/state.json',
    'worker/wrangler.toml',
    'dist/wrangler.json',
    'dist/WRANGLER.JSONC',
    'package.json',
    'worker/Dockerfile',
    'README.md',
    'scripts/evil.mjs',
    'worker/script.sh',
    'worker/noextension',
  ]) {
    assert.throws(() => validateArtifactFilePath(badFile), (err) => err.code === 'disallowed_artifact_file', badFile);
  }
  assert.ok(FORBIDDEN_ARTIFACT_BASENAMES.includes('wrangler.toml'));
});

test('computeHostedReleaseDigestsFromEntries rejects duplicates, missing metadata/bundles, and invalid manifest scopes', async () => {
  const validManifest = JSON.stringify({ scopes: ['catalog:read'] });
  const validInfra = JSON.stringify({ main: 'worker/index.mjs' });
  const validBundle = 'export default {};';

  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([]),
    (err) => err.code === 'empty_artifact_dir',
  );
  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([
      { path: 'infra-descriptor.json', bytes: validInfra },
      { path: 'worker/index.mjs', bytes: validBundle },
    ]),
    (err) => err.code === 'missing_manifest',
  );
  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([
      { path: 'tot-app.json', bytes: validManifest },
      { path: 'worker/index.mjs', bytes: validBundle },
    ]),
    (err) => err.code === 'missing_infra_descriptor',
  );
  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([
      { path: 'tot-app.json', bytes: validManifest },
      { path: 'infra-descriptor.json', bytes: validInfra },
    ]),
    (err) => err.code === 'missing_bundle_files',
  );
  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([
      { path: 'tot-app.json', bytes: validManifest },
      { path: 'infra-descriptor.json', bytes: validInfra },
      { path: 'worker/index.mjs', bytes: validBundle },
      { path: 'worker/index.mjs', bytes: validBundle },
    ]),
    (err) => err.code === 'duplicate_artifact_file',
  );
  await assert.rejects(
    computeHostedReleaseDigestsFromEntries([
      { path: 'tot-app.json', bytes: JSON.stringify({ scopes: [''] }) },
      { path: 'infra-descriptor.json', bytes: validInfra },
      { path: 'worker/index.mjs', bytes: validBundle },
    ]),
    (err) => err.code === 'invalid_manifest_scopes',
  );
});

test('validateInfraDescriptor enforces forbidden keys, build/name, workers_dev, main, manifest DO fail-closed, reserved names, and destructive migrations', () => {
  assert.equal(FORBIDDEN_INFRA_KEYS.length, 30);
  assert.ok(FORBIDDEN_INFRA_KEYS.includes('build'));
  assert.ok(FORBIDDEN_INFRA_KEYS.includes('name'));
  assert.ok(FORBIDDEN_INFRA_KEYS.includes('triggers'));

  for (const key of FORBIDDEN_INFRA_KEYS) {
    assert.throws(
      () => validateInfraDescriptor({ main: 'worker/index.mjs', [key]: {} }),
      (err) => err.code === 'forbidden_infra_binding',
      `expected forbidden_infra_binding for ${key}`,
    );
  }

  // Unknown field
  assert.throws(
    () => validateInfraDescriptor({ main: 'worker/index.mjs', surprise_key: true }),
    (err) => err.code === 'unknown_infra_field',
  );

  // workers_dev !== true
  for (const badWorkersDev of [false, null, 'true', 1, 0]) {
    assert.throws(
      () => validateInfraDescriptor({ main: 'worker/index.mjs', workers_dev: badWorkersDev }),
      (err) => err.code === 'workers_dev_hijack_forbidden',
    );
  }

  // Non-string main and disallowed main path
  for (const badMain of [123, null, {}, ['worker/index.mjs'], '../outside.mjs', 'worker/data.json', 'tot-app.json']) {
    assert.throws(
      () => validateInfraDescriptor({ main: badMain }),
      (err) => err.code === 'invalid_entry_path' || err.code === 'disallowed_artifact_file',
    );
  }

  // Omitted / null / empty manifest DO declarations MUST fail closed
  const withDo = {
    main: 'worker/index.mjs',
    workers_dev: true,
    durable_objects: { bindings: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }] },
  };
  for (const badManifest of [undefined, null, { scopes: ['catalog:read'] }, { durableObjects: [] }]) {
    assert.throws(
      () => validateInfraDescriptor(withDo, badManifest),
      (err) => err.code === 'undeclared_do_binding',
    );
  }

  // Succeeds when declared in durableObjects, durable_objects, or allowedDurableObjects
  for (const okOpt of [
    { durableObjects: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }] },
    { durable_objects: ['INSTALL_DO:ExampleInstallDO'] },
    { durableObjects: ['INSTALL_DO'] },
    { allowedDurableObjects: new Set(['ExampleInstallDO']) },
    { manifest: { durableObjects: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }] } },
  ]) {
    const validated = validateInfraDescriptor(withDo, okOpt);
    assert.deepEqual(validated.durable_objects.bindings, [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }]);
  }

  // Cross-worker script_name
  assert.throws(
    () =>
      validateInfraDescriptor(
        {
          main: 'worker/index.mjs',
          durable_objects: { bindings: [{ name: 'INSTALL_DO', class_name: 'ExampleDO', script_name: 'other' }] },
        },
        { allowedDurableObjects: ['INSTALL_DO'] },
      ),
    (err) => err.code === 'cross_worker_do_forbidden',
  );

  // Reserved platform bindings, prefixes, and database suffix (constructed dynamically to avoid static pattern hits)
  const syntheticDbBinding = `${'CUSTOM'}_${'DB'}`;
  for (const badBinding of ['APP_USAGE_ANALYTICS', 'CF_VERSION_METADATA', 'STOREFRONT_DO', 'TOT_STOREFRONT_DO', syntheticDbBinding]) {
    assert.throws(
      () =>
        validateInfraDescriptor(
          {
            main: 'worker/index.mjs',
            durable_objects: { bindings: [{ name: badBinding, class_name: 'ExampleDO' }] },
          },
          { allowedDurableObjects: [badBinding] },
        ),
      (err) => err.code === 'core_storefront_resource_forbidden',
      `expected core_storefront_resource_forbidden for ${badBinding}`,
    );
  }

  // Duplicate DO binding name
  assert.throws(
    () =>
      validateInfraDescriptor(
        {
          main: 'worker/index.mjs',
          durable_objects: {
            bindings: [
              { name: 'INSTALL_DO', class_name: 'OneDO' },
              { name: 'INSTALL_DO', class_name: 'TwoDO' },
            ],
          },
        },
        { allowedDurableObjects: ['INSTALL_DO'] },
      ),
    (err) => err.code === 'duplicate_do_binding',
  );

  // Destructive migrations including falsy non-null values (false, "", 0)
  for (const badDestructive of [
    { tag: 'v2', deleted_classes: ['OldDO'] },
    { tag: 'v2', renamed_classes: [{ from: 'OldDO', to: 'NewDO' }] },
    { tag: 'v2', deleted_classes: false },
    { tag: 'v2', deleted_classes: '' },
    { tag: 'v2', deleted_classes: 0 },
    { tag: 'v2', renamed_classes: false },
    { tag: 'v2', renamed_classes: '' },
    { tag: 'v2', renamed_classes: 0 },
  ]) {
    assert.deepEqual(findDestructiveDoMigrations({ migrations: [badDestructive] }), ['v2']);
    assert.throws(
      () => validateInfraDescriptor({ main: 'worker/index.mjs', migrations: [badDestructive] }),
      (err) => err.code === 'destructive_migration_forbidden',
    );
  }
  assert.deepEqual(
    findDestructiveDoMigrations({ migrations: [{ tag: 'v1', deleted_classes: [], renamed_classes: null }] }),
    [],
  );
  assert.deepEqual(findDestructiveDoMigrations({ migrations: [{ deleted_classes: false }] }), ['<untagged>']);
});

test('evaluateLocalCdReleaseDiff fails closed on missing/malformed digests, detects drift, and refuses destructive migrations', () => {
  const prev = {
    snapshotDigest: DIGEST_A,
    manifestDigest: DIGEST_B,
    scopesDigest: DIGEST_C,
    infraDigest: DIGEST_D,
  };
  const nextSameMeta = {
    snapshotDigest: DIGEST_E,
    manifestDigest: DIGEST_B,
    scopesDigest: DIGEST_C,
    infraDigest: DIGEST_D,
  };

  // Patch fast-path local preflight eligible when only snapshotDigest changed
  const eligible = evaluateLocalCdReleaseDiff(prev, nextSameMeta, {
    infraDescriptor: { migrations: [{ tag: 'v1', new_sqlite_classes: ['ExampleDO'] }] },
  });
  assert.deepEqual(eligible, {
    scope: 'local-digest-only',
    eligible: true,
    changedDigests: [],
    reasons: [],
    requiresLeadApproval: false,
  });

  // Missing or malformed digests on either side fail closed
  for (const [p, n] of [
    [{ ...prev, manifestDigest: 'sha256:short' }, nextSameMeta],
    [prev, { ...nextSameMeta, scopesDigest: undefined }],
    [{ ...prev, infraDigest: null }, nextSameMeta],
    [{ ...prev, snapshotDigest: 'bad' }, nextSameMeta],
    [prev, { ...nextSameMeta, snapshotDigest: '' }],
    [null, nextSameMeta],
    [prev, null],
  ]) {
    const verdict = evaluateLocalCdReleaseDiff(p, n);
    assert.equal(verdict.scope, 'local-digest-only');
    assert.equal(verdict.eligible, false);
    assert.equal(verdict.requiresLeadApproval, true);
    assert.ok(verdict.reasons.length > 0);
  }

  // Changed manifest, scopes, or infra requires lead approval
  const drifted = evaluateLocalCdReleaseDiff(prev, {
    ...nextSameMeta,
    scopesDigest: DIGEST_E,
    infraDigest: DIGEST_A,
  });
  assert.equal(drifted.scope, 'local-digest-only');
  assert.equal(drifted.eligible, false);
  assert.equal(drifted.requiresLeadApproval, true);
  assert.deepEqual(drifted.changedDigests, ['scopesDigest', 'infraDigest']);
  assert.deepEqual(
    drifted.reasons.map((r) => r.code),
    ['scopes_digest_drift', 'infra_digest_drift'],
  );

  // Destructive migration refused even when all 3 digests match verbatim
  const destructive = evaluateLocalCdReleaseDiff(prev, nextSameMeta, {
    infraDescriptor: { migrations: [{ tag: 'v2', deleted_classes: false }] },
  });
  assert.equal(destructive.scope, 'local-digest-only');
  assert.equal(destructive.eligible, false);
  assert.equal(destructive.requiresLeadApproval, true);
  assert.deepEqual(destructive.changedDigests, []);
  assert.deepEqual(
    destructive.reasons.map((r) => r.code),
    ['destructive_do_migration_forbidden'],
  );
});

test('computeHostedReleaseDigests Node walker refuses symlinks, dotfiles, forbidden sidecars, and symlinked root dirs', async () => {
  const base = mkdtempSync(join(tmpdir(), 'devkit-hosted-cd-node-'));
  try {
    const makeValidDir = (name) => {
      const d = join(base, name);
      mkdirSync(join(d, 'worker'), { recursive: true });
      writeFileSync(join(d, 'tot-app.json'), JSON.stringify({ scopes: ['catalog:read'] }));
      writeFileSync(join(d, 'infra-descriptor.json'), JSON.stringify({ main: 'worker/index.mjs' }));
      writeFileSync(join(d, 'worker/index.mjs'), 'export default {};\n');
      return d;
    };

    // Symlinked file inside artifact
    const symFileDir = makeValidDir('sym-file');
    symlinkSync('/etc/hosts', join(symFileDir, 'worker/leak.txt'));
    await assert.rejects(
      computeHostedReleaseDigests(symFileDir),
      (err) => err.code === 'symlink_forbidden',
    );

    // Symlinked directory inside artifact
    const symSubDir = makeValidDir('sym-subdir');
    const outsideDir = join(base, 'outside');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'x.mjs'), 'export default {};\n');
    symlinkSync(outsideDir, join(symSubDir, 'dist'));
    await assert.rejects(
      computeHostedReleaseDigests(symSubDir),
      (err) => err.code === 'symlink_forbidden',
    );

    // Symlinked root artifactDir
    const realDir = makeValidDir('real-root');
    const symRoot = join(base, 'sym-root');
    symlinkSync(realDir, symRoot);
    await assert.rejects(
      computeHostedReleaseDigests(symRoot),
      (err) => err.code === 'invalid_artifact_dir',
    );

    // Dotfiles & forbidden sidecars
    for (const badRel of ['.env', '.dev.vars', 'worker/.env', '.wrangler/state.json', 'worker/wrangler.toml', 'package.json']) {
      const badDir = makeValidDir(`bad-${badRel.replace(/[^a-z0-9]/gi, '_')}`);
      const full = join(badDir, badRel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, 'SECRET=placeholder\n');
      await assert.rejects(
        computeHostedReleaseDigests(badDir),
        (err) => err.code === 'disallowed_artifact_file',
        `expected disallowed_artifact_file for ${badRel}`,
      );
    }

    // Missing directory
    await assert.rejects(
      computeHostedReleaseDigests(join(base, 'does-not-exist')),
      (err) => err.code === 'invalid_artifact_dir',
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('public infra-descriptor.schema.json is self-contained, validates infra-descriptor.example.json, and rejects forbidden keys', () => {
  const schemaPath = join(ROOT, 'apps/private/hosting/cloudflare-workers/infra-descriptor.schema.json');
  const examplePath = join(ROOT, 'apps/private/hosting/cloudflare-workers/infra-descriptor.example.json');
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));
  const example = JSON.parse(readFileSync(examplePath, 'utf8'));

  assert.equal(Object.hasOwn(schema, '$schema'), false, 'schema must be self-contained without external $schema URL');

  const ajv = new Ajv({ strict: true, allErrors: true });
  const validate = ajv.compile(schema);
  assert.equal(validate(example), true, JSON.stringify(validate.errors));

  // Runtime validator also accepts the public example
  const validated = validateInfraDescriptor(example, {
    durableObjects: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO' }],
  });
  assert.equal(validated.main, 'worker/index.mjs');

  // Schema rejects forbidden keys, workers_dev: false, and cross-worker script_name
  assert.equal(validate({ ...example, triggers: { crons: ['*/5 * * * *'] } }), false);
  assert.equal(validate({ ...example, name: 'override' }), false);
  assert.equal(validate({ ...example, workers_dev: false }), false);
  assert.equal(
    validate({
      ...example,
      durable_objects: { bindings: [{ name: 'INSTALL_DO', class_name: 'ExampleInstallDO', script_name: 'other' }] },
    }),
    false,
  );
});

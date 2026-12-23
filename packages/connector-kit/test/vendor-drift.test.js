// Every app that vendors the kit must hold a byte-identical copy of packages/connector-kit/src,
// and no app may carry its own signature or token code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_NAME, VENDOR_DIR, checkAll, diffCopy, diffPinnedCopy, kitManifest, pinParityProblems, syncAll, vendorTargets, vendorTo } from '../scripts/vendor.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SRC = join(ROOT, 'packages/connector-kit/src');

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test('every recipe and example vendors the kit', () => {
  assert.deepEqual(vendorTargets().map((copy) => relative(ROOT, join(copy, '..', '..'))).sort(), [
    'apps/private/examples/connector-starter',
    'apps/private/examples/inventory-fulfillment-e2e',
    'apps/private/recipes/accounting-erp-sync',
    'apps/private/recipes/accounting-gl-close',
    'apps/private/recipes/affiliate-s2s-postback',
    'apps/private/recipes/bi-warehouse-export',
    'apps/private/recipes/dropship-multi-supplier',
    'apps/private/recipes/fulfillment-label-station',
    'apps/private/recipes/inventory-sync-wms',
    'apps/private/recipes/marketing-esp-sync',
    'apps/private/recipes/odoo-erp-bridge',
    'apps/private/recipes/pos-inventory-sync',
  ]);
});

test('every vendored copy equals packages/connector-kit/src', () => {
  assert.deepEqual(checkAll(), []);
});

function relativeFiles(dir) {
  return files(dir).map((f) => relative(dir, f).split('\\').join('/')).sort();
}

test('a drifted copy is reported by file', () => {
  const copy = mkdtempSync(join(tmpdir(), 'kit-copy-'));
  for (const rel of relativeFiles(SRC)) {
    const dest = join(copy, rel);
    mkdirSync(join(dest, '..'), { recursive: true });
    writeFileSync(dest, readFileSync(join(SRC, rel)));
  }
  assert.deepEqual(diffCopy(copy), []);
  writeFileSync(join(copy, 'api.js'), `${readFileSync(join(SRC, 'api.js'), 'utf8')}\n// edited`);
  writeFileSync(join(copy, 'extra.js'), '');
  assert.deepEqual(diffCopy(copy).sort(), ['differs api.js', 'extra extra.js']);
});

test('kitManifest lists every source file with a sha256 and a stable digest', () => {
  const manifest = kitManifest();
  assert.deepEqual(Object.keys(manifest.files), relativeFiles(SRC));
  assert.match(manifest.digest, /^[0-9a-f]{64}$/);
  assert.equal(manifest.version, JSON.parse(readFileSync(join(SRC, '..', 'package.json'), 'utf8')).version);
  assert.deepEqual(kitManifest(), manifest);
  assert.equal(manifest.files['index.d.ts'].sha256, createHash('sha256').update(readFileSync(join(SRC, 'index.d.ts'))).digest('hex'));
  assert.ok(manifest.files['hosted-worker/index.js'], 'manifest includes nested hosted-worker files');
});

test('--to refuses unknown CLI flags and diffCopy flags symlinks', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.equal(run('--bogus-flag').status, 2);
  const copy = join(mkdtempSync(join(tmpdir(), 'kit-sym-')), 'vendor');
  assert.equal(run('--to', copy).status, 0);
  symlinkSync(join(SRC, 'api.js'), join(copy, 'link.js'));
  assert.ok(diffCopy(copy).some((p) => p.includes('symlink link.js')));
  assert.equal(run('--to', copy, '--check').status, 1);
});

test('--to vendors into any directory and --to --check reports drift, without touching the repo', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const dir = join(mkdtempSync(join(tmpdir(), 'kit-to-')), 'vendor', 'connector-kit');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.equal(run('--to', dir).status, 0);
  assert.deepEqual(diffCopy(dir), []);
  assert.equal(run('--to', dir, '--check').status, 0);
  writeFileSync(join(dir, 'api.js'), 'tampered');
  const drift = run('--to', dir, '--check');
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /differs api\.js/);
  assert.equal(run('--to').status, 2);
  assert.equal(JSON.parse(run('--manifest').stdout).digest, kitManifest().digest);
});

test('--to refuses a destination that holds other files, or the kit source and its ancestors, and keeps them', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const project = mkdtempSync(join(tmpdir(), 'kit-guard-'));
  writeFileSync(join(project, 'keep-me.txt'), 'precious');
  mkdirSync(join(project, 'src'));
  writeFileSync(join(project, 'src', 'app.py'), 'print(1)');
  for (const unsafe of [project, join(project, 'src')]) {
    const res = run('--to', unsafe);
    assert.equal(res.status, 2, unsafe);
    assert.match(res.stderr, /refusing to replace/);
  }
  assert.equal(readFileSync(join(project, 'keep-me.txt'), 'utf8'), 'precious');
  for (const unsafe of [SRC, join(SRC, '..'), ROOT, join(SRC, 'sub')]) {
    const res = run('--to', unsafe);
    assert.equal(res.status, 2, unsafe);
    assert.match(res.stderr, /refusing to vendor/);
  }
  assert.deepEqual(diffCopy(SRC), []);
  // a prior vendoring (older bytes recorded in its manifest) is upgraded in place
  const copy = join(project, 'vendor-copy');
  assert.equal(run('--to', copy).status, 0);
  const manifestPath = join(copy, MANIFEST_NAME);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  writeFileSync(join(copy, 'api.js'), 'older kit version');
  manifest.files['api.js'] = createHash('sha256').update('older kit version').digest('hex');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  assert.equal(run('--to', copy).status, 0);
  assert.deepEqual(diffCopy(copy), []);
  assert.equal(readFileSync(join(project, 'keep-me.txt'), 'utf8'), 'precious');
});

test('--to refuses a kit-named file it cannot prove is a kit file, unless --adopt', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const dir = mkdtempSync(join(tmpdir(), 'kit-index-'));
  writeFileSync(join(dir, 'index.js'), 'consumer entrypoint');
  const res = run('--to', dir);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /index\.js is not provably a connector-kit file/);
  assert.equal(readFileSync(join(dir, 'index.js'), 'utf8'), 'consumer entrypoint');
  // a locally edited file in a managed copy is also not ours to overwrite
  const copy = join(dir, 'managed');
  assert.equal(run('--to', copy).status, 0);
  writeFileSync(join(copy, 'api.js'), 'local edit');
  assert.equal(run('--to', copy).status, 2);
  assert.equal(readFileSync(join(copy, 'api.js'), 'utf8'), 'local edit');
  // explicit opt-in covers an old manifest-less copy
  assert.equal(run('--to', copy, '--adopt').status, 0);
  assert.deepEqual(diffCopy(copy), []);
});

test('--to never deletes: an unmanaged JavaScript-only directory is refused and survives', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const dir = mkdtempSync(join(tmpdir(), 'kit-js-only-'));
  writeFileSync(join(dir, 'app.js'), 'sentinel');
  writeFileSync(join(dir, 'api.js'), 'kit-named neighbour is replaced, others are not');
  const res = run('--to', dir);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /app\.js/);
  assert.equal(readFileSync(join(dir, 'app.js'), 'utf8'), 'sentinel');
  assert.equal(readFileSync(join(dir, 'api.js'), 'utf8'), 'kit-named neighbour is replaced, others are not');
  // a symlink to the kit source is resolved before the overlap check
  const link = join(mkdtempSync(join(tmpdir(), 'kit-link-')), 'kit');
  symlinkSync(SRC, link);
  const viaLink = run('--to', link);
  assert.equal(viaLink.status, 2);
  assert.match(viaLink.stderr, /refusing to vendor/);
  assert.deepEqual(diffCopy(SRC), []);
});

test('syncAll keeps the provenance rules: a locally edited managed file is refused unless adopted', () => {
  const root = mkdtempSync(join(tmpdir(), 'kit-sync-'));
  const app = join(root, 'apps/private/recipes/demo');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'package.json'), '{}');
  syncAll(root);
  syncAll(root); // an untouched managed copy upgrades fine
  const edited = join(app, VENDOR_DIR, 'index.js');
  writeFileSync(edited, 'local edit');
  assert.throws(() => syncAll(root), /not provably a connector-kit file/);
  assert.equal(readFileSync(edited, 'utf8'), 'local edit');
  syncAll(root, { adopt: true });
  assert.deepEqual(diffCopy(join(app, VENDOR_DIR)), []);
});

test('--to refuses a manifest that is not a regular file and never writes through it', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const base = mkdtempSync(join(tmpdir(), 'kit-manifest-link-'));
  const victim = join(base, 'victim.txt');
  writeFileSync(victim, 'precious');
  const dir = join(base, 'copy');
  mkdirSync(dir);
  symlinkSync(victim, join(dir, MANIFEST_NAME));
  const res = run('--to', dir, '--adopt');
  assert.equal(res.status, 2);
  assert.match(res.stderr, /not a regular file/);
  assert.equal(readFileSync(victim, 'utf8'), 'precious');
});

test('--to --check reports a malformed, mismatched or non-regular manifest', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const dir = join(mkdtempSync(join(tmpdir(), 'kit-manifest-check-')), 'copy');
  assert.equal(run('--to', dir).status, 0);
  assert.equal(run('--to', dir, '--check').status, 0);
  const manifestPath = join(dir, MANIFEST_NAME);
  const good = readFileSync(manifestPath, 'utf8');
  for (const [bad, pattern] of [
    ['not json {', /invalid .*not valid JSON/],
    ['{"files":[]}', /invalid .*no files map/],
    [good.replace(/[0-9a-f]{64}/, '0'.repeat(64)), /mismatch .*hashes differ/],
  ]) {
    writeFileSync(manifestPath, bad);
    const res = run('--to', dir, '--check');
    assert.equal(res.status, 1, bad);
    assert.match(res.stderr, pattern);
  }
  unlinkSync(manifestPath);
  symlinkSync(join(dir, 'does-not-exist'), manifestPath); // dangling link must not crash --check
  const res = run('--to', dir, '--check');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not a regular file/);
});

test('recipe and example sources hold no token, signature or digest code of their own', () => {
  const own = vendorTargets().flatMap((copy) => {
    const app = join(copy, '..', '..');
    return files(app).filter((f) => f.endsWith('.mjs') && !f.includes('/vendor/') && !f.includes('/test/'));
  });
  assert.ok(own.length > 0, 'app source scan must not be empty');
  for (const file of own) {
    const code = readFileSync(file, 'utf8');
    assert.doesNotMatch(code, /grant_type|signature-input|content-digest|createHmac|createSign|createVerify|subtle\./i, relative(ROOT, file));
  }
});

test('pinParityProblems catches stale PIN.json kitVersion and mismatched KIT_VERSION', () => {
  assert.deepEqual(pinParityProblems(), []);

  const fakeRoot = mkdtempSync(join(tmpdir(), 'kit-pin-parity-'));
  const fakeSrc = join(fakeRoot, 'packages/connector-kit/src');
  const fakeApp = join(fakeRoot, 'apps/private/recipes/demo');
  mkdirSync(fakeSrc, { recursive: true });
  mkdirSync(fakeApp, { recursive: true });
  writeFileSync(join(fakeRoot, 'packages/connector-kit/package.json'), JSON.stringify({ version: '1.4.0' }));
  writeFileSync(join(fakeSrc, 'index.js'), "export const KIT_VERSION = '1.4.0';\n");
  writeFileSync(join(fakeApp, 'package.json'), '{}');
  writeFileSync(join(fakeApp, 'PIN.json'), JSON.stringify({ kitVersion: '1.4.0' }));
  assert.deepEqual(pinParityProblems(fakeRoot, fakeSrc), []);

  // Stale PIN.json kitVersion fails closed
  writeFileSync(join(fakeApp, 'PIN.json'), JSON.stringify({ kitVersion: '1.3.0' }));
  const pinErrs = pinParityProblems(fakeRoot, fakeSrc);
  assert.equal(pinErrs.length, 1);
  assert.match(pinErrs[0], /PIN\.json.*1\.3\.0.*1\.4\.0/);

  // Mismatched KIT_VERSION in src/index.js fails closed
  writeFileSync(join(fakeApp, 'PIN.json'), JSON.stringify({ kitVersion: '1.4.0' }));
  writeFileSync(join(fakeSrc, 'index.js'), "export const KIT_VERSION = '1.3.9';\n");
  const verErrs = pinParityProblems(fakeRoot, fakeSrc);
  assert.equal(verErrs.length, 1);
  assert.match(verErrs[0], /KIT_VERSION.*1\.3\.9.*1\.4\.0/);
});

test('--to --pin writes PIN.json with src commit + sha256s, upgrades cleanly, and --pin --check catches drift', () => {
  const script = join(ROOT, 'packages/connector-kit/scripts/vendor.mjs');
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const srcDirty = spawnSync('git', ['-C', ROOT, 'status', '--porcelain', '--', 'packages/connector-kit/src'], { encoding: 'utf8' }).stdout.trim().length > 0;

  // Deterministic pin/upgrade/drift round-trip (works even while editing packages/connector-kit/src)
  const unitCopy = join(mkdtempSync(join(tmpdir(), 'kit-pin-unit-')), 'vendor', 'connector-kit');
  const syntheticCommit = 'a'.repeat(40);
  vendorTo(unitCopy, SRC, { pin: true, commit: syntheticCommit, apiVersion: '2026-12-01' });
  assert.deepEqual(diffPinnedCopy(unitCopy, SRC, { commit: syntheticCommit }), []);
  const unitPin = JSON.parse(readFileSync(join(unitCopy, 'PIN.json'), 'utf8'));
  assert.equal(unitPin.source, 'tokenoftrust/storefront-devkit');
  assert.equal(unitPin.path, 'packages/connector-kit/src');
  assert.equal(unitPin.commit, syntheticCommit);
  assert.equal(unitPin.apiVersion, '2026-12-01');
  assert.deepEqual(Object.keys(unitPin.files), relativeFiles(SRC));

  // Re-vendoring over an existing PIN.json succeeds without adopt
  vendorTo(unitCopy, SRC, { pin: true, commit: syntheticCommit, apiVersion: '2026-12-01' });
  // Tampering with PIN.json commit is caught by diffPinnedCopy
  writeFileSync(join(unitCopy, 'PIN.json'), JSON.stringify({ ...unitPin, commit: '0'.repeat(40) }));
  assert.match(diffPinnedCopy(unitCopy, SRC, { commit: syntheticCommit }).join('\n'), /mismatch PIN\.json: commit/);
  // Tampering with a vendored file is refused without adopt
  writeFileSync(join(unitCopy, 'PIN.json'), JSON.stringify(unitPin));
  writeFileSync(join(unitCopy, 'api.js'), 'local edit');
  assert.throws(() => vendorTo(unitCopy, SRC, { pin: true, commit: syntheticCommit }));
  vendorTo(unitCopy, SRC, { pin: true, commit: syntheticCommit, adopt: true });
  assert.deepEqual(diffPinnedCopy(unitCopy, SRC, { commit: syntheticCommit }), []);

  // CLI path: refuses dirty packages/connector-kit/src fail-closed, or runs full CLI round-trip when clean
  const copy = join(mkdtempSync(join(tmpdir(), 'kit-pin-to-')), 'vendor', 'connector-kit');
  const first = run('--to', copy, '--pin');
  if (srcDirty) {
    assert.equal(first.status, 2);
    assert.match(first.stderr, /uncommitted changes/);
  } else {
    assert.equal(first.status, 0, first.stderr);
    assert.equal(run('--to', copy, '--pin', '--check').status, 0);
    const pin = JSON.parse(readFileSync(join(copy, 'PIN.json'), 'utf8'));
    assert.match(pin.commit, /^[0-9a-f]{40}$/);
    writeFileSync(join(copy, 'PIN.json'), JSON.stringify({ ...pin, commit: '0'.repeat(40) }));
    const skewed = run('--to', copy, '--pin', '--check');
    assert.equal(skewed.status, 1);
    assert.match(skewed.stderr, /mismatch PIN\.json: commit/);
  }
});

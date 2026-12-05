import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (file, args) => execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', stdio: 'pipe' });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pinnedSha = /const pinnedSha = '([0-9a-f]{40})'/.exec(readFileSync(join(root, 'scripts/sync-private-contract.mjs'), 'utf8'))[1];
const contractNames = (dir) => [
  'openapi.yaml', 'asyncapi.yaml', 'scopes.json', 'tot-app.schema.json',
  ...readdirSync(join(dir, 'export-schemas')).filter((n) => n.endsWith('.schema.json')).sort().map((n) => `export-schemas/${n}`),
];

// Synthetic pinned-source bundle built from tracked files only: the checked-in contract bytes,
// except that each file named in `upstream` differs from the checked-in bytes by a suffix,
// which models a local overlay on top of the pinned upstream file.
function makeSource(temp, upstream = {}) {
  const contract = join(temp, 'apps/private/contract');
  const source = join(temp, 'source');
  mkdirSync(join(source, 'export-schemas'), { recursive: true });
  const names = contractNames(contract);
  const sums = [];
  for (const name of names) {
    const bytes = Buffer.concat([readFileSync(join(contract, name)), Buffer.from(upstream[name] ?? '')]);
    writeFileSync(join(source, name), bytes);
    sums.push(`${sha256(bytes)}  ${name}`);
  }
  writeFileSync(join(source, 'SOURCE_SHA.txt'), `${pinnedSha}\n`);
  writeFileSync(join(source, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
  return { source, names };
}

function setup() {
  const temp = mkdtempSync(join(tmpdir(), 'devkit-contract-'));
  cpSync(join(root, 'scripts/sync-private-contract.mjs'), join(temp, 'scripts/sync-private-contract.mjs'), { recursive: true, force: true });
  cpSync(join(root, 'apps/private/contract'), join(temp, 'apps/private/contract'), { recursive: true });
  return { temp, script: join(temp, 'scripts/sync-private-contract.mjs'), meta: join(temp, 'apps/private/contract/sync.json') };
}

test('pinned contract import checks source checksums and detects checked-in tampering', () => {
  const { temp, script, meta } = setup();
  try {
    // Plain pin: no overlays, checked-in bytes are the pinned bytes.
    const sync = JSON.parse(readFileSync(meta, 'utf8'));
    delete sync.localOverlays;
    writeFileSync(meta, `${JSON.stringify(sync, null, 2)}\n`);
    const { source, names } = makeSource(temp);
    assert.match(run(script, ['--check', '--source', source]), new RegExp(`contract parity passed: ${names.length} files`));
    const targetFile = join(temp, 'apps/private/contract/openapi.yaml');
    writeFileSync(targetFile, readFileSync(targetFile, 'utf8') + '\n# tampered\n');
    assert.throws(() => run(script, ['--check']), /checked-in hash mismatch: openapi.yaml/);
    assert.match(run(script, ['--source', source]), new RegExp(`synced ${names.length} files`));
    assert.match(run(script, ['--check', '--source', source]), new RegExp(`contract parity passed: ${names.length} files`));
    chmodSync(join(source, 'openapi.yaml'), 0o644);
    writeFileSync(join(source, 'openapi.yaml'), readFileSync(join(source, 'openapi.yaml'), 'utf8') + '\n# tampered\n');
    assert.throws(() => run(script, ['--source', source]), /source hash mismatch: openapi.yaml/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('checked-in overlays are compared to the recorded upstream hashes, not the overlay bytes', () => {
  const { temp, script, meta } = setup();
  try {
    const sync = JSON.parse(readFileSync(meta, 'utf8'));
    assert.deepEqual(Object.keys(sync.localOverlays.upstreamFiles).sort(), ['openapi.yaml', 'tot-app.schema.json']);
    // The synthetic upstream differs from the overlay bytes; record its hashes as the upstream pins.
    const upstream = { 'openapi.yaml': '\n# upstream\n', 'tot-app.schema.json': '\n' };
    const { source } = makeSource(temp, upstream);
    for (const name of Object.keys(upstream)) sync.localOverlays.upstreamFiles[name] = sha256(readFileSync(join(source, name)));
    writeFileSync(meta, `${JSON.stringify(sync, null, 2)}\n`);
    assert.match(run(script, ['--check', '--source', source]), /contract parity passed: 14 files/);
    // A source whose overlaid file does not match the recorded upstream hash fails parity.
    const driftedSource = join(temp, 'source-drift');
    cpSync(source, driftedSource, { recursive: true });
    const drifted = join(driftedSource, 'openapi.yaml');
    writeFileSync(drifted, readFileSync(drifted, 'utf8') + '# drift\n');
    const lines = readFileSync(join(driftedSource, 'SHA256SUMS.txt'), 'utf8').trim().split('\n')
      .map((line) => (line.endsWith('  openapi.yaml') ? `${sha256(readFileSync(drifted))}  openapi.yaml` : line));
    writeFileSync(join(driftedSource, 'SHA256SUMS.txt'), `${lines.join('\n')}\n`);
    assert.throws(() => run(script, ['--check', '--source', driftedSource]), /source parity mismatch: openapi.yaml/);
    // Tampering with the checked-in overlay bytes is still caught without a source.
    const overlayFile = join(temp, 'apps/private/contract/tot-app.schema.json');
    writeFileSync(overlayFile, readFileSync(overlayFile, 'utf8') + '\n');
    assert.throws(() => run(script, ['--check']), /checked-in hash mismatch: tot-app.schema.json/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

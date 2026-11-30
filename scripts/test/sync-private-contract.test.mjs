import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (file, args) => execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', stdio: 'pipe' });
test('pinned contract import checks source checksums and detects checked-in tampering', () => {
  const temp = mkdtempSync(join(tmpdir(), 'devkit-contract-'));
  try {
    cpSync(join(root, 'scripts/sync-private-contract.mjs'), join(temp, 'scripts/sync-private-contract.mjs'), { recursive: true, force: true });
    cpSync(join(root, 'apps/private/contract'), join(temp, 'apps/private/contract'), { recursive: true });
    const source = join(temp, 'source');
    cpSync(join(root, '.tot-ref-storefront-3348d7d5b'), source, { recursive: true });
    const script = join(temp, 'scripts/sync-private-contract.mjs');
    assert.match(run(script, ['--check', '--source', source]), /contract parity passed: 14 files/);
    const targetFile = join(temp, 'apps/private/contract/openapi.yaml');
    writeFileSync(targetFile, readFileSync(targetFile, 'utf8') + '\n# tampered\n');
    assert.throws(() => run(script, ['--check']), /checked-in hash mismatch: openapi.yaml/);
    assert.match(run(script, ['--source', source]), /synced 14 files/);
    assert.match(run(script, ['--check', '--source', source]), /contract parity passed: 14 files/);
    chmodSync(join(source, 'openapi.yaml'), 0o644);
    writeFileSync(join(source, 'openapi.yaml'), readFileSync(join(source, 'openapi.yaml'), 'utf8') + '\n# tampered\n');
    assert.throws(() => run(script, ['--source', source]), /source hash mismatch: openapi.yaml/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

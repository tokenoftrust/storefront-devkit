import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const run = (file, args) => execFileSync(process.execPath, [file, ...args], { encoding: 'utf8', stdio: 'pipe' });
test('discovery is deterministic and fails drift or a missing recipe path', () => {
  const temp = mkdtempSync(join(tmpdir(), 'devkit-discovery-'));
  try {
    mkdirSync(join(temp, 'scripts'), { recursive: true });
    cpSync(join(root, 'scripts/generate-discovery.mjs'), join(temp, 'scripts/generate-discovery.mjs'));
    cpSync(join(root, 'manifest.json'), join(temp, 'manifest.json'));
    cpSync(join(root, 'llms.txt'), join(temp, 'llms.txt'));
    mkdirSync(join(temp, 'apps/private/contract'), { recursive: true });
    cpSync(join(root, 'apps/private/contract/sync.json'), join(temp, 'apps/private/contract/sync.json'));
    const sync = JSON.parse(readFileSync(join(root, 'apps/private/contract/sync.json'), 'utf8'));
    for (const path of Object.keys(sync.files).filter((p) => p.startsWith('export-schemas/'))) {
      const dest = join(temp, 'apps/private/contract', path);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, '{}\n');
    }
    for (const slug of ['marketing-esp-sync', 'accounting-gl-close', 'affiliate-s2s-postback', 'bi-warehouse-export']) {
      const dir = join(temp, 'apps/private/recipes', slug);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'README.md'), `# ${slug}\n`);
      writeFileSync(join(dir, 'tot-app.json'), '{}\n');
    }
    const fixtures = JSON.parse(readFileSync(join(temp, 'manifest.json'), 'utf8'));
    const values = fixtures.assets.flatMap((asset) => [asset.path, ...Object.values(asset.links ?? {})]);
    values.push(...[...readFileSync(join(temp, 'llms.txt'), 'utf8').matchAll(/\]\(\.\/([^)]*)\)/g)].map((match) => match[1]));
    for (const value of values) {
      if (typeof value !== 'string' || /:|\*| /.test(value)) continue;
      const path = value.split('#')[0].replace(/^\.\//, '').replace(/\/$/, '');
      if (!path || existsSync(join(temp, path)) || !existsSync(join(root, path))) continue;
      if (statSync(join(root, path)).isDirectory()) mkdirSync(join(temp, path), { recursive: true });
      else { mkdirSync(dirname(join(temp, path)), { recursive: true }); writeFileSync(join(temp, path), 'fixture\n'); }
    }
    const script = join(temp, 'scripts/generate-discovery.mjs');
    run(script, []);
    assert.match(run(script, ['--check']), /discovery passed: 10 export schemas and 4 recipes/);
    const llms = join(temp, 'llms.txt');
    writeFileSync(llms, readFileSync(llms, 'utf8').replace('v1.8.1', 'v1.7.0'));
    assert.throws(() => run(script, ['--check']), /llms.txt discovery drift/);
    run(script, []);
    const manifestPath = join(temp, 'manifest.json');
    const validManifest = readFileSync(manifestPath, 'utf8');
    writeFileSync(manifestPath, validManifest.replace('"apps/private/hosting/README.md"', '"apps/private/hosting/MISSING.md"'));
    assert.throws(() => run(script, ['--check']), /discovery path missing: .*: apps\/private\/hosting\/MISSING.md/);
    writeFileSync(manifestPath, validManifest);
    rmSync(join(temp, 'apps/private/recipes/bi-warehouse-export'), { recursive: true });
    assert.throws(() => run(script, ['--check']), /discovery path missing: private-app-recipe-bi-warehouse-export: apps\/private\/recipes\/bi-warehouse-export/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

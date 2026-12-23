// The kit is vendored into other projects: it must stay self-contained,
// dependency-free, runtime-neutral and free of integration-vendor names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = fileURLToPath(new URL('..', import.meta.url));
// Assembled from fragments so this file does not itself contain the names a grep looks for.
const VENDOR_NAMES = new RegExp(['ship' + 'station', 'sku' + 'vault', 'duo' + 'plane'].join('|'), 'i');

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test('no vendor names anywhere in the kit', () => {
  const hits = files(KIT).filter((f) => VENDOR_NAMES.test(readFileSync(f, 'utf8')) || VENDOR_NAMES.test(relative(KIT, f)));
  assert.deepEqual(hits.map((f) => relative(KIT, f)), []);
});

const NODE_ONLY_ENTRYPOINTS = new Map([
  ['hosted-cd/node.js', new Set(['node:fs', 'node:path'])],
]);

// Test-only subpath entrypoints must never be imported or re-exported by runtime
// modules (such as src/index.js) so Worker bundles stay free of test doubles.
const TEST_ONLY_ENTRYPOINTS = new Set(['order-fixtures.js']);

test('kit source imports only its own modules (no node: built-ins outside explicit node entrypoints, no packages, no dynamic code)', () => {
  const srcRoot = resolve(join(KIT, 'src'));
  for (const file of files(srcRoot)) {
    const relFromSrc = relative(srcRoot, file).split(sep).join('/');
    const allowedNodeBuiltins = NODE_ONLY_ENTRYPOINTS.get(relFromSrc) ?? null;
    const raw = readFileSync(file, 'utf8');
    const specifiers = [...raw.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const s of specifiers) {
      if (allowedNodeBuiltins && allowedNodeBuiltins.has(s)) continue;
      assert.match(s, /^\.\.?\/(?:[a-z-]+\/)*[a-z-]+\.js$/, `${relative(KIT, file)} imports ${s}`);
      const target = resolve(dirname(file), s);
      assert.ok(target.startsWith(srcRoot + sep), `${relative(KIT, file)} import escapes src/: ${s}`);
      const targetRel = relative(srcRoot, target).split(sep).join('/');
      assert.ok(!NODE_ONLY_ENTRYPOINTS.has(targetRel), `${relative(KIT, file)} must not import Node-only entrypoint ${targetRel}`);
      assert.ok(!TEST_ONLY_ENTRYPOINTS.has(targetRel), `${relative(KIT, file)} must not import test-only entrypoint ${targetRel}`);
    }
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bBuffer\b|\bprocess\./, `${relative(KIT, file)} uses a Node-only global`);
    assert.doesNotMatch(code, /\beval\s*\(|\bnew\s+Function\s*\(|\bimport\s*\(/, `${relative(KIT, file)} uses dynamic code execution`);
  }
});

test('the kit is private, unpublished and has no dependencies', () => {
  const pkg = JSON.parse(readFileSync(join(KIT, 'package.json'), 'utf8'));
  assert.equal(pkg.private, true);
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.publishConfig, undefined);
});

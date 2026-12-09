import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  diffSkus,
  extractSkusFromCsv,
  extractSkusFromJson,
  fetchStorefrontInventorySkus,
  parseCsv,
  parseSkuSource,
} from '../../tools/lib/sku-diff.mjs';
import { runCli } from '../../tools/sku-diff.mjs';

const CLI_PATH = fileURLToPath(new URL('../../tools/sku-diff.mjs', import.meta.url));

function withTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sku-diff-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('diffSkus classifies matched, vendorOnly, and storefrontOnly with deterministic sorting', () => {
  const result = diffSkus(
    ['SKU-B', 'SKU-A', 'VENDOR-ONLY-2', 'VENDOR-ONLY-1'],
    ['SKU-A', 'STORE-ONLY-1', 'SKU-B'],
  );
  assert.equal(result.matchedCount, 2);
  assert.equal(result.vendorCount, 4);
  assert.equal(result.storefrontCount, 3);
  assert.equal(result.vendorOnlyCount, 2);
  assert.equal(result.storefrontOnlyCount, 1);
  assert.deepEqual(result.vendorOnly, ['VENDOR-ONLY-1', 'VENDOR-ONLY-2']);
  assert.deepEqual(result.storefrontOnly, ['STORE-ONLY-1']);
  assert.deepEqual(result.vendorDuplicates, []);
  assert.deepEqual(result.storefrontDuplicates, []);
});

test('diffSkus handles whitespace trimming, --no-trim, duplicates, and case-insensitive normalization', () => {
  const trimmed = diffSkus(
    ['  SKU-100  ', 'SKU-100', 'sku-200', '   ', ''],
    ['SKU-100', 'SKU-200', 'SKU-200'],
  );
  assert.equal(trimmed.matchedCount, 1);
  assert.deepEqual(trimmed.vendorOnly, ['sku-200']);
  assert.deepEqual(trimmed.storefrontOnly, ['SKU-200']);
  assert.deepEqual(trimmed.vendorDuplicates, ['SKU-100']);
  assert.deepEqual(trimmed.storefrontDuplicates, ['SKU-200']);

  const ci = diffSkus(['  sku-100 ', 'SKU-200', 'sku-200'], ['SKU-100', 'sku-200'], { caseInsensitive: true });
  assert.equal(ci.matchedCount, 2);
  assert.deepEqual(ci.vendorOnly, []);
  assert.deepEqual(ci.storefrontOnly, []);
  assert.deepEqual(ci.vendorDuplicates, ['SKU-200']);

  const untrimmed = diffSkus([' SKU-1 '], ['SKU-1'], { trim: false });
  assert.equal(untrimmed.matchedCount, 0);
  assert.deepEqual(untrimmed.vendorOnly, [' SKU-1 ']);
  assert.deepEqual(untrimmed.storefrontOnly, ['SKU-1']);
});

test('extractSkusFromJson handles arrays, wrapped Storefront inventory responses, custom fields, and nested variants', () => {
  assert.deepEqual(extractSkusFromJson(['A', 'B']), ['A', 'B']);
  assert.deepEqual(
    extractSkusFromJson({
      items: [
        { sku: 'SF-001', available: true, quantity: 10 },
        { sku: 'SF-002', available: false, quantity: 0 },
      ],
      nextCursor: null,
    }),
    ['SF-001', 'SF-002'],
  );
  assert.deepEqual(
    extractSkusFromJson({ products: [{ meta: { vendorSku: 'V-10' } }, { meta: { vendorSku: 'V-20' } }] }, { field: 'meta.vendorSku' }),
    ['V-10', 'V-20'],
  );
  assert.deepEqual(
    extractSkusFromJson({ products: [{ handle: 'p1', variants: [{ sku: 'VAR-1' }, { sku: 'VAR-2' }] }] }),
    ['VAR-1', 'VAR-2'],
  );
});

test('parseCsv and extractSkusFromCsv handle BOM, CRLF, quoted commas, escaped quotes, and custom column names', () => {
  const csv = '\uFEFFitem_code,Title,Qty\r\n"SKU-001","Widget, ""Pro"" Edition",12\r\nSKU-002,Basic,0\r\n\r\n';
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.headers, ['item_code', 'Title', 'Qty']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].Title, 'Widget, "Pro" Edition');

  assert.deepEqual(extractSkusFromCsv(csv, { field: 'item_code' }), ['SKU-001', 'SKU-002']);
  assert.throws(() => extractSkusFromCsv(csv, { field: 'missing_col' }), /not found/);
});

test('CLI compares CSV vendor export against Storefront inventory JSON with --json and human output', (t) => {
  const dir = withTempDir(t);
  const vendorPath = join(dir, 'vendor.csv');
  const storefrontPath = join(dir, 'storefront-inventory.json');

  writeFileSync(vendorPath, 'vendor_sku,qty\n SKU-ALPHA ,10\nSKU-BETA,5\nSKU-ALPHA,10\nsku-gamma,2\n');
  writeFileSync(
    storefrontPath,
    JSON.stringify({
      items: [
        { sku: 'SKU-ALPHA', available: true, quantity: 10 },
        { sku: 'SKU-GAMMA', available: true, quantity: 2 },
        { sku: 'SKU-STORE-ONLY', available: false, quantity: 0 },
      ],
    }),
  );

  const jsonRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--vendor', vendorPath, '--storefront', storefrontPath, '--case-insensitive', '--json'],
    { encoding: 'utf8' },
  );
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const report = JSON.parse(jsonRun.stdout);
  assert.equal(report.matchedCount, 2);
  assert.deepEqual(report.vendorOnly, ['SKU-BETA']);
  assert.deepEqual(report.storefrontOnly, ['SKU-STORE-ONLY']);
  assert.deepEqual(report.vendorDuplicates, ['SKU-ALPHA']);
  assert.deepEqual(report.normalization, { trim: true, caseInsensitive: true });

  const humanRun = spawnSync(
    process.execPath,
    [CLI_PATH, '--vendor', vendorPath, '--storefront', storefrontPath],
    { encoding: 'utf8' },
  );
  assert.equal(humanRun.status, 0, humanRun.stderr);
  assert.match(humanRun.stdout, /Matched SKUs:\s+1/);
  assert.match(humanRun.stdout, /- SKU-BETA/);
  assert.match(humanRun.stdout, /- sku-gamma/);
  assert.match(humanRun.stdout, /- SKU-STORE-ONLY/);
});

test('live Storefront fetch follows nextCursor pagination, routes tenant path, and never logs bearer tokens', async (t) => {
  const dir = withTempDir(t);
  const vendorPath = join(dir, 'vendor.json');
  writeFileSync(vendorPath, JSON.stringify([{ sku: 'LIVE-1' }, { sku: 'LIVE-3' }, { sku: 'VENDOR-EXTRA' }]));

  const secretToken = 'EXAMPLE_SUPER_SECRET_BEARER_TOKEN_999';
  const seenRequests = [];

  const server = http.createServer((req, res) => {
    seenRequests.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${secretToken}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'unauthorized' }));
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const cursor = url.searchParams.get('cursor');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (!cursor) {
      res.end(JSON.stringify({ items: [{ sku: 'LIVE-1' }, { sku: 'LIVE-2' }], nextCursor: 'page-2' }));
    } else {
      res.end(JSON.stringify({ items: [{ sku: 'LIVE-3' }], nextCursor: null }));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();

  let out = '';
  let err = '';
  const code = await runCli(
    [
      '--vendor',
      vendorPath,
      '--storefront-url',
      `http://127.0.0.1:${port}`,
      '--tenant',
      'example-merchant.test',
      '--location-id',
      'loc-main',
      '--token',
      secretToken,
      '--json',
    ],
    {
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
    },
  );

  assert.equal(code, 0, err);
  assert.equal(seenRequests.length, 2);
  assert.match(seenRequests[0].url, /^\/example-merchant\.test\/api\/apps\/v1\/inventory\?limit=100&locationId=loc-main$/);
  assert.match(seenRequests[1].url, /cursor=page-2/);
  assert.ok(!out.includes(secretToken), 'stdout must never contain bearer token');
  assert.ok(!err.includes(secretToken), 'stderr must never contain bearer token');

  const report = JSON.parse(out);
  assert.equal(report.matchedCount, 2);
  assert.deepEqual(report.vendorOnly, ['VENDOR-EXTRA']);
  assert.deepEqual(report.storefrontOnly, ['LIVE-2']);
});

test('live fetch redacts tokens on transport/auth errors and refuses insecure non-loopback HTTP URLs', async (t) => {
  const dir = withTempDir(t);
  const vendorPath = join(dir, 'vendor.json');
  writeFileSync(vendorPath, JSON.stringify(['SKU-1']));

  const secretToken = 'EXAMPLE_TOKEN_NEVER_LEAK_12345';
  let out = '';
  let err = '';
  const code = await runCli(
    ['--vendor', vendorPath, '--storefront-url', 'https://store.example.test', '--token', secretToken],
    {
      fetchImpl: async () => {
        throw new Error(`upstream failed for Bearer ${secretToken}`);
      },
      stdout: { write: (s) => { out += s; } },
      stderr: { write: (s) => { err += s; } },
    },
  );
  assert.equal(code, 1);
  assert.equal(out, '');
  assert.match(err, /\[REDACTED\]/);
  assert.ok(!err.includes(secretToken), 'token must be redacted from error output');

  await assert.rejects(
    fetchStorefrontInventorySkus({
      storefrontUrl: 'http://store.example.test',
      token: secretToken,
      fetchImpl: async () => { throw new Error('should not fetch'); },
    }),
    /https:\/\/ is required/,
  );

  assert.deepEqual(parseSkuSource('["A","B"]', { format: 'auto' }), ['A', 'B']);
});

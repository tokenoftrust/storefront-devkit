import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scanText, scanPublicArtifacts, REQUIRED_FILES, REQUIRED_DIRECTORIES } from '../scan-public-artifacts.mjs';

const contract = 'apps/private/contract/';
const example = `${contract}examples/adversarial.json`;
const reason = (text, code, name = example) => assert.ok(scanText(name, text).some(f => f.reason === code), code);
const clean = (name, text) => assert.deepEqual(scanText(name, text), []);

for (const [name, value, code] of [
  ['internal route', '/api/apps/internal/config', 'INTERNAL_ROUTE'],
  ['admin route', '/api/apps/admin/install', 'INTERNAL_ROUTE'],
  ['escaped route', '\\u002fapi/apps/admin/install', 'INTERNAL_ROUTE'],
  ['parameter store', '/tot/production/secret', 'INTERNAL_RESOURCE'],
  ['binding', 'TENANT_CACHE', 'INTERNAL_RESOURCE'],
  ['D1 binding', 'STOREFRONT_DB', 'INTERNAL_RESOURCE'],
  ['service', 'tot-storefront-prod', 'INTERNAL_RESOURCE'],
  ['internal table', 'app_install_credentials', 'INTERNAL_RESOURCE'],
  ['tracking', 'G-ABC1234567', 'TRACKING_ID'],
  ['advertising', 'AW-123456789', 'TRACKING_ID'],
  ['domain', 'https://merchant.vendor.dev/api', 'NON_EXAMPLE_DOMAIN'],
  ['bare domain', 'merchant.vendor.com', 'NON_EXAMPLE_DOMAIN'],
  ['IP host', 'https://192.0.2.19/api', 'NON_EXAMPLE_DOMAIN'],
  ['email', 'person@merchant.vendor.com', 'PII'],
  ['phone', '+14155552671', 'PII'],
  ['AWS key', 'AKIAABCDEFGHIJKLMNOP', 'CREDENTIAL'],
  ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.abcdefghijklmnop', 'CREDENTIAL'],
  ['private key', '-----BEGIN PRIVATE KEY-----', 'CREDENTIAL'],
]) test(`rejects ${name}`, () => reason(JSON.stringify({ value }).replace('\\\\u002f', '\\u002f'), code));

test('rejects literal secrets and fixture identity fields', () => {
  for (const key of ['clientSecret', 'api_key', 'access_token', 'password']) reason(JSON.stringify({ [key]: 'arbitrary-real-value-239' }), 'CREDENTIAL');
  for (const key of ['name', 'line1', 'phoneE164', 'identifier']) reason(JSON.stringify({ [key]: 'unapproved-personal-value' }), 'PII');
});

test('allows reserved domains and visibly synthetic fixtures', () => clean(example, JSON.stringify({ email: 'person@example.com', url: 'https://app.example.test/callback', name: 'Pat Example', line1: '123 Example Street', phoneE164: '+12025550123', clientSecret: 'EXAMPLE_ONLY', trackingNumber: 'EXAMPLE000123456' })));

test('JSON metadata allowances are structural, not string or line based', () => {
  const name = `${contract}tot-app.schema.json`;
  clean(name, '{"$schema":"https://json-schema.org/draft/2020-12/schema","$id":"https://storefront.tokenoftrust.com/private-apps/contract/tot-app.schema.json"}');
  for (const value of ['https://json-schema.org/draft/2020-12/schema', 'https://storefront.tokenoftrust.com/private-apps/contract/tot-app.schema.json']) {
    reason(JSON.stringify({ example: value }), 'NON_EXAMPLE_DOMAIN', name);
    reason(JSON.stringify({ $schema: value }), 'NON_EXAMPLE_DOMAIN', example);
  }
  reason('{"$schema":"https://json-schema.org.evil.com/schema"}', 'NON_EXAMPLE_DOMAIN', name);
  reason('{"$schema":"https://json-schema.org/schema","example":"https://json-schema.org/schema"}', 'NON_EXAMPLE_DOMAIN', name);
});

test('OpenAPI origins only at authorized structural positions', () => {
  const name = `${contract}openapi.yaml`;
  const head = 'openapi: 3.1.0\ninfo:\n  title: Example\n  version: "1"\n';
  clean(name, head + 'servers:\n  - url: https://{tenant}.tokenoftrust.store/api/apps/v1\n  - url: https://tot-preview.tokenoftrust.store/api/apps/v1\nexternalDocs:\n  url: https://storefront.tokenoftrust.com\n');
  for (const url of ['https://{tenant}.tokenoftrust.store/api/apps/v1', 'https://tot-preview.tokenoftrust.store/api/apps/v1', 'https://storefront.tokenoftrust.com']) {
    reason(head + `components:\n  schemas:\n    Thing:\n      example: ${url}\n`, 'NON_EXAMPLE_DOMAIN', name);
    reason(head + `infoExample: { servers: [{ url: '${url}' }] }\n`, 'NON_EXAMPLE_DOMAIN', name);
  }
  reason(head + 'servers:\n  - url: https://tot-preview.tokenoftrust.store.evil.com/api/apps/v1\n', 'NON_EXAMPLE_DOMAIN', name);
  reason(head + 'externalDocs:\n  url: https://storefront.tokenoftrust.com\n  example: https://storefront.tokenoftrust.com\n', 'NON_EXAMPLE_DOMAIN', name);
});

test('routing documentation origin is restricted to metadata description', () => {
  const name = `${contract}asyncapi.yaml`;
  clean(name, 'asyncapi: 2.6.0\ninfo:\n  description: >\n    Published metadata https://storefront.tokenoftrust.store/.well-known/tot-app-authorization-metadata\n');
  reason('asyncapi: 2.6.0\ncomponents:\n  examples:\n    value: https://storefront.tokenoftrust.store/.well-known/tot-app-authorization-metadata\n', 'NON_EXAMPLE_DOMAIN', name);
  reason('asyncapi: 2.6.0\ninfo:\n  description: >\n    https://storefront.tokenoftrust.store/secret\n', 'NON_EXAMPLE_DOMAIN', name);
});

test('fails closed on parse failures and duplicate keys', () => {
  for (const text of ['{', '{"x":1,"x":2}', '{"example":"ok"} trailing']) reason(text, 'PARSE_FAILURE');
  for (const text of ['openapi: [', 'openapi: 3.1.0\ninfo:\n title: one\n   title: two\n', 'openapi: 3.1.0\ninfo: &shared {}\nother: *shared\n']) reason(text, 'PARSE_FAILURE', `${contract}openapi.yaml`);
});

test('all output fields are closed diagnostics without payloads', () => {
  const failures = scanText(example, '{"email":"person@merchant.vendor.com","secret":"do-not-output-this"}');
  assert.ok(failures.length);
  for (const finding of failures) assert.deepEqual(Object.keys(finding).sort(), ['line', 'path', 'reason']);
  assert.ok(!JSON.stringify(failures).includes('do-not-output-this'));
  assert.ok(!JSON.stringify(failures).includes('person@'));
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '.scan-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const dir of REQUIRED_DIRECTORIES) fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const file of REQUIRED_FILES) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), file.endsWith('.json') ? '{}' : file.endsWith('.yaml') ? 'version: "1"\n' : 'example\n');
  }
  return root;
}

test('directory scan fails closed on missing, unreadable and symlinked artifacts', t => {
  const root = fixture(t);
  assert.deepEqual(scanPublicArtifacts(root), []);
  const file = path.join(root, REQUIRED_FILES[0]);
  fs.unlinkSync(file);
  assert.ok(scanPublicArtifacts(root).some(f => f.reason === 'MISSING_ARTIFACT'));
  fs.writeFileSync(file, '{}'); fs.chmodSync(file, 0);
  assert.ok(scanPublicArtifacts(root).some(f => f.reason === 'UNREADABLE_ARTIFACT'));
  fs.chmodSync(file, 0o600); fs.unlinkSync(file); fs.symlinkSync('manifest.json', file);
  assert.ok(scanPublicArtifacts(root).some(f => f.reason === 'SYMLINK_ARTIFACT'));
});

test('recursive scan includes arbitrary additions and vendored kit', t => {
  const root = fixture(t);
  const file = 'apps/private/recipes/marketing-esp-sync/connector-kit/src/new.js';
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), 'const endpoint = "https://private.vendor.dev";');
  assert.ok(scanPublicArtifacts(root).some(f => f.path === file && f.reason === 'NON_EXAMPLE_DOMAIN'));
});

test('CLI is nonzero on leak and never emits payload', t => {
  const root = fixture(t);
  fs.appendFileSync(path.join(root, 'llms.txt'), '\nhttps://private.vendor.dev\n');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scan-public-artifacts.mjs', import.meta.url)), '--root', root], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.ok(!`${result.stdout}${result.stderr}`.includes('private.vendor.dev'));
  const findings = JSON.parse(result.stdout);
  assert.ok(findings.some(f => f.path === 'llms.txt' && f.reason === 'NON_EXAMPLE_DOMAIN'));
});

test('rejects empty files, invalid UTF-8, wrong file types and symlinked ancestors', t => {
  const root = fixture(t), file = path.join(root, 'llms.txt');
  fs.writeFileSync(file, '');
  assert.ok(scanPublicArtifacts(root).some(f => f.path === 'llms.txt' && f.reason === 'EMPTY_ARTIFACT'));
  fs.writeFileSync(file, Buffer.from([0xff, 0xfe]));
  assert.ok(scanPublicArtifacts(root).some(f => f.path === 'llms.txt' && f.reason === 'UNREADABLE_ARTIFACT'));
  fs.unlinkSync(file); fs.mkdirSync(file);
  assert.ok(scanPublicArtifacts(root).some(f => f.path === 'llms.txt' && f.reason === 'INVALID_ARTIFACT_TYPE'));
  const dir = path.join(root, 'apps/private/contract');
  fs.renameSync(dir, `${dir}-target`); fs.symlinkSync('contract-target', dir);
  assert.ok(scanPublicArtifacts(root).some(f => f.path === 'apps/private/contract' && f.reason === 'SYMLINK_ARTIFACT'));
});

test('YAML aliases cannot relocate an allowed origin into fixture data', () => {
  const name = `${contract}openapi.yaml`;
  const source = 'openapi: 3.1.0\npaths:\n  /admin/install:\n    servers: &adminServers\n      - url: https://tot-preview.tokenoftrust.store/api/apps\n  /admin/rotate:\n    servers: *adminServers\n';
  clean(name, source);
  reason(source + 'example: *adminServers\n', 'PARSE_FAILURE', name);
  reason(source + 'other: *missing\n', 'PARSE_FAILURE', name);
  reason(source.replace('servers: *adminServers', 'servers: *missing'), 'PARSE_FAILURE', name);
});

test('duplicate YAML sequence object fields are rejected', () => reason('openapi: 3.1.0\nservers:\n  - url: https://tot-preview.tokenoftrust.store/api/apps\n    url: https://tot-preview.tokenoftrust.store/api/apps\n', 'PARSE_FAILURE', `${contract}openapi.yaml`));

test('public protocol identifiers and code syntax are not mistaken for hostnames or PII', () => {
  clean('apps/private/recipes/marketing-esp-sync/vendor/connector-kit/index.js', '// private-apps@1.8\nconst type = "com.tokenoftrust.storefront.app.installed";\nconst demo = "https://store.example.com";\n// The URL shape is scheme://host[:port].\nconst slash = /\\//g;');
});

test('detects credential env assignments, authorization literals, and uncommon host fields', () => {
  reason('ACCESS_TOKEN=non-placeholder-credential\n', 'CREDENTIAL', 'apps/private/recipes/marketing-esp-sync/.env');
  reason('const headers = { Authorization: "Bearer non-placeholder-credential" };', 'CREDENTIAL', 'apps/private/recipes/marketing-esp-sync/index.mjs');
  reason(JSON.stringify({ domain: 'merchant.privatezone' }), 'NON_EXAMPLE_DOMAIN');
  reason(JSON.stringify({ url: 'postgres://merchant.privatezone/database' }), 'NON_EXAMPLE_DOMAIN');
  reason(JSON.stringify({ contact: '(415) 555-2671' }), 'PII');
});

test('OpenAPI contact origin is allowed only in the exact metadata field', () => {
  const origin = 'https://storefront.tokenoftrust.com';
  const allowed = `openapi: 3.1.0\ninfo:\n  contact:\n    url: ${origin}\n`;
  const name = `${contract}openapi.yaml`;
  clean(name, allowed);
  for (const text of [
    `openapi: 3.1.0\ninfo:\n  contact:\n    example: ${origin}\n`,
    `openapi: 3.1.0\nexamples:\n  info:\n    contact:\n      url: ${origin}\n`,
    `openapi: 3.1.0\ninfo:\n  contact:\n    url:\n      example: ${origin}\n`,
    allowed + `example: ${origin}\n`,
    allowed.replace(origin, `${origin}.evil.com`),
    allowed.replace(origin, `${origin}/private`),
  ]) reason(text, 'NON_EXAMPLE_DOMAIN', name);
  for (const wrongDoc of [`${contract}asyncapi.yaml`, `${contract}examples/openapi.yaml`, 'apps/private/recipes/marketing-esp-sync/openapi.yaml']) reason(allowed, 'NON_EXAMPLE_DOMAIN', wrongDoc);
});

test('AsyncAPI gateway origins are allowed only as direct named server URLs', () => {
  const name = `${contract}asyncapi.yaml`;
  for (const host of ['{tenant}.tokenoftrust.store', 'tot-preview.tokenoftrust.store']) {
    for (const origin of [host, `https://${host}`]) {
      const allowed = `asyncapi: 2.6.0\nservers:\n  gateway:\n    url: '${origin}'\n    protocol: https\n`;
      clean(name, allowed);
      for (const text of [
        `asyncapi: 2.6.0\nexamples:\n  servers:\n    gateway:\n      url: '${origin}'\n`,
        `asyncapi: 2.6.0\nservers:\n  gateway:\n    example: '${origin}'\n`,
        `asyncapi: 2.6.0\nservers:\n  gateway:\n    url:\n      example: '${origin}'\n`,
        `asyncapi: 2.6.0\nservers:\n  - url: '${origin}'\n`,
        allowed + `example: '${origin}'\n`,
        allowed.replace(origin, `${origin}.evil.com`),
      ]) reason(text, 'NON_EXAMPLE_DOMAIN', name);
      for (const wrongDoc of [`${contract}openapi.yaml`, `${contract}examples/asyncapi.yaml`, 'apps/private/recipes/marketing-esp-sync/asyncapi.yaml']) reason(allowed, 'NON_EXAMPLE_DOMAIN', wrongDoc);
    }
    for (const suffix of ['/private', ':8443', '?token=example']) reason(`asyncapi: 2.6.0\nservers:\n  gateway:\n    url: 'https://${host}${suffix}'\n`, 'NON_EXAMPLE_DOMAIN', name);
  }
});

test('upstream-scrubbed control names remain forbidden everywhere', () => {
  for (const value of ['APPS_ADMIN_SECRET', 'APP_CONTACT_READS_PER_HOUR']) {
    reason(JSON.stringify({ value }), 'INTERNAL_RESOURCE');
    reason(`openapi: 3.1.0\ninfo:\n  description: '${value}'\n`, 'INTERNAL_RESOURCE', `${contract}openapi.yaml`);
  }
});

test('literal dotted keys cannot impersonate nested metadata paths', () => {
  for (const key of ['info.contact.url', 'externalDocs.url']) reason(`${key}: https://storefront.tokenoftrust.com\n`, 'NON_EXAMPLE_DOMAIN', `${contract}openapi.yaml`);
  reason('info.description: https://storefront.tokenoftrust.store/.well-known/tot-app-authorization-metadata\n', 'NON_EXAMPLE_DOMAIN', `${contract}asyncapi.yaml`);
  reason('servers.gateway.url: https://tot-preview.tokenoftrust.store\n', 'NON_EXAMPLE_DOMAIN', `${contract}asyncapi.yaml`);
});

test('fixture paths never receive JSON Schema metadata exemptions', () => {
  const name = `${contract}fixtures/tot-app.schema.json`;
  reason('{"$schema":"https://json-schema.org/draft/2020-12/schema"}', 'NON_EXAMPLE_DOMAIN', name);
  reason('{"$id":"https://storefront.tokenoftrust.com/private-apps/contract/tot-app.schema.json"}', 'NON_EXAMPLE_DOMAIN', name);
});

test('hosting guides, examples, connector recipes, tools, and README are scanned and reject non-example domains and concrete cloud hosts', t => {
  for (const dir of [
    'apps/private/hosting',
    'apps/private/examples',
    'apps/private/recipes/dropship-multi-supplier',
    'apps/private/recipes/fulfillment-label-station',
    'apps/private/recipes/inventory-sync-wms',
  ]) {
    assert.ok(REQUIRED_DIRECTORIES.includes(dir), `missing required directory: ${dir}`);
  }
  for (const file of ['apps/private/README.md', 'tools/sku-diff.mjs', 'tools/lib/sku-diff.mjs']) {
    assert.ok(REQUIRED_FILES.includes(file), `missing required file: ${file}`);
  }
  for (const domain of ['real-merchant-acme.com', 'merchant-prod-shop.com', 'shop.real-merchant-acme.com', 'www.merchant-prod-shop.com']) {
    reason(`tenant: "${domain}"`, 'NON_EXAMPLE_DOMAIN', 'apps/private/hosting/README.md');
    reason(`const tenantId = "${domain}";`, 'NON_EXAMPLE_DOMAIN', 'apps/private/examples/inventory-fulfillment-e2e/index.mjs');
    reason(`https://${domain}/api`, 'NON_EXAMPLE_DOMAIN', 'apps/private/recipes/dropship-multi-supplier/README.md');
    reason(`https://${domain}/api`, 'NON_EXAMPLE_DOMAIN', 'tools/sku-diff.mjs');
    reason(`https://${domain}/api`, 'NON_EXAMPLE_DOMAIN', 'apps/private/README.md');
  }
  // Concrete cloud hostnames and real service-account emails must fail closed in hosting guides.
  reason('https://real-merchant-connector.prod-acct.workers.dev/webhooks', 'NON_EXAMPLE_DOMAIN', 'apps/private/hosting/cloudflare-workers/README.md');
  reason('https://real-connector-abc123-uc.a.run.app/webhooks', 'NON_EXAMPLE_DOMAIN', 'apps/private/hosting/google-cloud-run/README.md');
  reason('reconciler@real-prod-project-123.iam.gserviceaccount.com', 'PII', 'apps/private/hosting/google-cloud-run/README.md');
  reason('https://real-tenant-tunnel.trycloudflare.com/webhooks', 'NON_EXAMPLE_DOMAIN', 'apps/private/hosting/containers-and-tunnels/README.md');

  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'apps/private/hosting/README.md'), 'Store A (real-merchant-acme.com)\n');
  fs.writeFileSync(path.join(root, 'apps/private/examples/inventory-fulfillment-e2e/index.mjs'), 'const tenant = "merchant-prod-shop.com";\n');
  fs.writeFileSync(path.join(root, 'apps/private/recipes/inventory-sync-wms/README.md'), 'https://real-merchant-acme.com\n');
  fs.writeFileSync(path.join(root, 'tools/sku-diff.mjs'), 'const url = "https://merchant-prod-shop.com";\n');
  const findings = scanPublicArtifacts(root);
  assert.ok(findings.some(f => f.path === 'apps/private/hosting/README.md' && f.reason === 'NON_EXAMPLE_DOMAIN'));
  assert.ok(findings.some(f => f.path === 'apps/private/examples/inventory-fulfillment-e2e/index.mjs' && f.reason === 'NON_EXAMPLE_DOMAIN'));
  assert.ok(findings.some(f => f.path === 'apps/private/recipes/inventory-sync-wms/README.md' && f.reason === 'NON_EXAMPLE_DOMAIN'));
  assert.ok(findings.some(f => f.path === 'tools/sku-diff.mjs' && f.reason === 'NON_EXAMPLE_DOMAIN'));
});

test('hosted-worker provider-credentials allowance is exact and rejects subpaths, suffixes, account_id, and home paths', () => {
  assert.ok(REQUIRED_DIRECTORIES.includes('packages/connector-kit/src'));
  for (const r of ['accounting-erp-sync', 'odoo-erp-bridge', 'pos-inventory-sync']) {
    assert.ok(REQUIRED_DIRECTORIES.includes(`apps/private/recipes/${r}/vendor/connector-kit`));
  }
  // Exact documented endpoint is permitted only in hosted-worker kit, exact vendored targets, and Cloudflare hosting docs.
  assert.deepEqual(
    scanText('packages/connector-kit/src/hosted-worker/tot-worker.js', "const p = '/api/apps/internal/provider-credentials';\n"),
    [],
  );
  assert.deepEqual(
    scanText('apps/private/recipes/accounting-erp-sync/vendor/connector-kit/hosted-worker/tot-worker.js', "const p = '/api/apps/internal/provider-credentials';\n"),
    [],
  );
  assert.deepEqual(
    scanText('apps/private/hosting/cloudflare-workers/README.md', 'GET `/api/apps/internal/provider-credentials?provider=<slug>`\n'),
    [],
  );
  // Disallowed outside hosted-worker / Cloudflare hosting docs, including arbitrary nested vendor paths.
  reason("const p = '/api/apps/internal/provider-credentials';", 'INTERNAL_ROUTE', 'apps/private/README.md');
  reason("const p = '/api/apps/internal/provider-credentials';", 'INTERNAL_ROUTE', 'apps/private/recipes/marketing-esp-sync/nested/vendor/connector-kit/hosted-worker/tot-worker.js');
  reason("const p = '/api/apps/internal/provider-credentials';", 'INTERNAL_ROUTE', 'apps/private/recipes/unknown-app/vendor/connector-kit/hosted-worker/tot-worker.js');
  // Subpaths, hyphen suffixes, and same-line second internal routes MUST fail closed.
  reason("const p = '/api/apps/internal/provider-credentials/rotate';", 'INTERNAL_ROUTE', 'packages/connector-kit/src/hosted-worker/tot-worker.js');
  reason("const p = '/api/apps/internal/provider-credentials-admin';", 'INTERNAL_ROUTE', 'packages/connector-kit/src/hosted-worker/tot-worker.js');
  reason(
    "const a = '/api/apps/internal/provider-credentials'; const b = '/api/apps/internal/secrets';",
    'INTERNAL_ROUTE',
    'packages/connector-kit/src/hosted-worker/tot-worker.js',
  );
  // Real 32-hex Cloudflare account_id and local home-directory paths fail closed.
  reason('account_id = "0123456789abcdef0123456789abcdef"', 'INTERNAL_RESOURCE', 'apps/private/hosting/cloudflare-workers/wrangler.toml.template');
  reason('WRANGLER_BIN="/Users/exampledev/src/app/node_modules/.bin/wrangler"', 'INTERNAL_RESOURCE', 'apps/private/hosting/cloudflare-workers/deploy.sh.template');
  reason('WRANGLER_BIN="/home/exampledev/src/app/node_modules/.bin/wrangler"', 'INTERNAL_RESOURCE', 'apps/private/hosting/cloudflare-workers/deploy.sh.template');
});

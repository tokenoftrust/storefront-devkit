// Comprehensive unit + security regression tests for packages/connector-kit/src/hosted-worker/
// and apps/private/hosting/cloudflare-workers/{provision,deploy}.sh.template.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_COST_CENTER,
  DEFAULT_OWNER_TEAM,
  USAGE_ANALYTICS_DATASET,
  allowedStorefrontOrigins,
  buildUsageDataPoint,
  contentDigestFor,
  createDoStateStore,
  createFifoQueue,
  createHostedWorker,
  createInstallDurableObject,
  createSeenEventsStore,
  createStructuredLogger,
  derivePublicJwk,
  doNameForInstall,
  fetchProviderCredentials,
  hasUsageAnalytics,
  lookupOwn,
  normalizeInstallEnv,
  resolveAllowedOrigin,
  resolveWorkerSigningConfig,
  safeErrorSummary,
  safeFetch,
  scrubForLog,
  toOwnMap,
  writeUsageDataPoint,
} from '../src/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CF_HOSTING_DIR = join(ROOT, 'apps/private/hosting/cloudflare-workers');

// Tiny in-memory SQLite-compatible adapter for createDoStateStore tests.
function createMemorySql() {
  const table = new Map();
  return {
    exec(query, ...bindings) {
      const q = query.trim().toUpperCase();
      if (q.startsWith('CREATE TABLE')) return { toArray: () => [] };
      if (q.startsWith('SELECT V FROM STATE WHERE K = ?')) {
        const key = String(bindings[0]);
        return { toArray: () => (table.has(key) ? [{ v: table.get(key) }] : []) };
      }
      if (q.startsWith('INSERT INTO STATE')) {
        table.set(String(bindings[0]), String(bindings[1]));
        return { toArray: () => [], rowsWritten: 1 };
      }
      if (q.startsWith('DELETE FROM STATE WHERE K = ? AND CAST')) {
        const key = String(bindings[0]);
        const nowMs = Number(bindings[1]);
        if (table.has(key) && Number(JSON.parse(table.get(key))) <= nowMs) table.delete(key);
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT 1 AS HIT FROM STATE WHERE K = ?')) {
        const key = String(bindings[0]);
        return { toArray: () => (table.has(key) ? [{ hit: 1 }] : []) };
      }
      if (q.startsWith('INSERT OR IGNORE INTO STATE')) {
        const key = String(bindings[0]);
        if (!table.has(key)) table.set(key, String(bindings[1]));
        return { toArray: () => [] };
      }
      if (q.startsWith('DELETE FROM STATE WHERE K = ?')) {
        table.delete(String(bindings[0]));
        return { toArray: () => [] };
      }
      if (q.startsWith('SELECT K, V FROM STATE WHERE K >= ?')) {
        const start = String(bindings[0]);
        const end = String(bindings[1]);
        const rows = [...table.entries()]
          .filter(([k]) => k >= start && k < end)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => ({ k, v }));
        return { toArray: () => rows };
      }
      throw new Error(`Unsupported test SQL: ${query}`);
    },
    dump() {
      return Object.fromEntries(table.entries());
    },
  };
}

async function generateEs256Jwk(kid = 'k-test-1') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  priv.kid = kid;
  priv.use = 'sig';
  priv.alg = 'ES256';
  return priv;
}

async function generateRsaWebhookKey(kid = 'sf-wh-1') {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  pub.kid = kid;
  pub.use = 'sig';
  pub.alg = 'RS256';
  return { privateKey: pair.privateKey, publicJwk: pub, kid };
}

async function signStorefrontRequest({ method, url, bodyText, signingKey, nowMs }) {
  const rawBytes = new TextEncoder().encode(bodyText ?? '');
  const headers = new Headers();
  if (method === 'POST') {
    headers.set('content-type', 'application/json');
  }
  headers.set('content-digest', await contentDigestFor(rawBytes));
  const created = Math.floor(nowMs / 1000);
  const expires = created + 300;
  const covered = ['"@method"', '"@target-uri"', '"content-digest"'];
  const params = `(${covered.join(' ')});created=${created};expires=${expires};keyid="${signingKey.kid}";alg="rsa-v1_5-sha256"`;
  const lines = [
    `"@method": ${method}`,
    `"@target-uri": ${url}`,
    `"content-digest": ${headers.get('content-digest')}`,
    `"@signature-params": ${params}`,
  ];
  const sigBuf = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    signingKey.privateKey,
    new TextEncoder().encode(lines.join('\n')),
  );
  const sigB64 = Buffer.from(new Uint8Array(sigBuf)).toString('base64');
  headers.set('signature-input', `sig1=${params}`);
  headers.set('signature', `sig1=:${sigB64}:`);
  return new Request(url, {
    method,
    headers,
    ...(method === 'POST' ? { body: rawBytes } : {}),
  });
}

function runAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

// ---------------------------------------------------------------------------
// 1. Security primitives (redirect refusal, fail-closed scrubbing, own lookups)
// ---------------------------------------------------------------------------

test('lookupOwn and toOwnMap reject prototype-chain keys', () => {
  const map = { valid: 'ok' };
  assert.equal(lookupOwn(map, 'valid'), 'ok');
  assert.equal(lookupOwn(map, 'toString'), undefined);
  assert.equal(lookupOwn(map, 'constructor'), undefined);
  assert.equal(lookupOwn(map, '__proto__'), undefined);
  assert.equal(lookupOwn(null, 'valid'), undefined);

  const nullProto = toOwnMap({ alpha: 1 });
  assert.equal(Object.getPrototypeOf(nullProto), null);
  assert.equal(nullProto.alpha, 1);
  assert.equal(nullProto.toString, undefined);
});

test('safeFetch enforces redirect: manual, cancels 3xx bodies, and blocks insecure/userinfo/unallowlisted URLs', async () => {
  let seenInit;
  let cancelled = false;
  await assert.rejects(
    () =>
      safeFetch(
        'https://api.example.com/v1/orders',
        { method: 'POST', redirect: 'follow', headers: { authorization: 'Bearer secret' } },
        {
          fetchImpl: async (_url, init) => {
            seenInit = init;
            return {
              status: 307,
              headers: new Headers(),
              body: { cancel: async () => { cancelled = true; } },
            };
          },
        },
      ),
    (err) => err.code === 'redirect_refused' && err.status === 307,
  );
  assert.equal(seenInit.redirect, 'manual');
  assert.equal(cancelled, true);

  await assert.rejects(
    () => safeFetch('http://api.example.com/v1/orders', {}, { fetchImpl: async () => new Response('ok') }),
    (err) => err.code === 'insecure_url',
  );
  await assert.rejects(
    () => safeFetch('https://user:pass@api.example.com/v1/orders', {}, { fetchImpl: async () => new Response('ok') }),
    (err) => err.code === 'userinfo_not_allowed',
  );
  await assert.rejects(
    () =>
      safeFetch(
        'https://evil.example.net/v1/orders',
        {},
        { allowedOrigins: ['https://api.example.com'], fetchImpl: async () => new Response('ok') },
      ),
    (err) => err.code === 'origin_not_allowed',
  );
  // Empty or non-iterable allowedOrigins fails closed (never skips origin restriction)
  await assert.rejects(
    () => safeFetch('https://api.example.com/v1/orders', {}, { allowedOrigins: [], fetchImpl: async () => new Response('ok') }),
    (err) => err.code === 'origin_not_allowed',
  );
  await assert.rejects(
    () => safeFetch('https://api.example.com/v1/orders', {}, { allowedOrigins: null, fetchImpl: async () => new Response('ok') }),
    (err) => err.code === 'origin_not_allowed',
  );

  // Explicit loopback opt-in succeeds for 200
  const okRes = await safeFetch(
    'http://127.0.0.1:8787/test',
    {},
    { allowLoopbackHttp: true, fetchImpl: async () => new Response('ok', { status: 200 }) },
  );
  assert.equal(okRes.status, 200);
});

test('scrubForLog fails closed past depth limit, redacts PII/secrets, and never invokes getters or toJSON', () => {
  let getterCalled = false;
  let toJsonCalled = false;
  const deep = { a: { b: { c: { d1: { e: { f: { g: { email: 'leak@example.com' } } } } } } } };
  const scrubbedDeep = scrubForLog(deep, 6);
  assert.equal(scrubbedDeep.a.b.c.d1.e.f.g, '[truncated]');
  assert.ok(!JSON.stringify(scrubbedDeep).includes('leak@example.com'));

  const hostile = {
    email: 'buyer@example.com',
    shipTo: { street: '123 Main', zip: '10001' },
    privateKey: 'super-secret',
    x_api_key: 'key-123',
    d: 'ec-private-d',
    p: 'rsa-prime-p',
    q: 'rsa-prime-q',
    dp: 'rsa-dp',
    dq: 'rsa-dq',
    qi: 'rsa-qi',
    k: 'sym-k',
    jwk: { kty: 'EC', d: 'secret' },
    cookie: 'sid=abc',
    okField: 'keep-me',
    toJSON() {
      toJsonCalled = true;
      return { leaked: true };
    },
  };
  Object.defineProperty(hostile, 'trap', {
    enumerable: true,
    get() {
      getterCalled = true;
      return 'boom';
    },
  });
  const out = scrubForLog(hostile);
  assert.equal(getterCalled, false);
  assert.equal(toJsonCalled, false);
  assert.equal(out.email, '[redacted]');
  assert.equal(out.shipTo, '[redacted]');
  assert.equal(out.privateKey, '[secret]');
  assert.equal(out.x_api_key, '[secret]');
  assert.equal(out.d, '[secret]');
  assert.equal(out.p, '[secret]');
  assert.equal(out.q, '[secret]');
  assert.equal(out.dp, '[secret]');
  assert.equal(out.dq, '[secret]');
  assert.equal(out.qi, '[secret]');
  assert.equal(out.k, '[secret]');
  assert.equal(out.jwk, '[secret]');
  assert.equal(out.cookie, '[secret]');
  assert.equal(out.okField, 'keep-me');
  assert.equal(out.trap, undefined);

  const lines = [];
  const logger = createStructuredLogger({
    service: 'storefront-app-test',
    appId: 'com.example.test',
    env: 'preview',
    now: () => Date.UTC(2026, 0, 1),
    write: (line) => lines.push(JSON.parse(line)),
  });
  const err = Object.assign(new Error('Authorization: Bearer secret-token https://example.com?t=leak'), {
    code: 'provider_failed',
    status: 502,
    requestId: 'req-42',
    diagnosticRef: 'arbitrary-secret-not-a-tot-ref',
  });
  logger.error('test.failed', err, { tenantId: 'acme.example', installId: 'inst_1', email: 'pii@example.com' });
  assert.equal(lines.length, 1);
  assert.equal(lines[0].service, 'storefront-app-test');
  assert.equal(lines[0].appId, 'com.example.test');
  assert.equal(lines[0].env, 'preview');
  assert.equal(lines[0].tenantId, 'acme.example');
  assert.equal(lines[0].errorCode, 'provider_failed');
  assert.equal(lines[0].email, '[redacted]');
  assert.ok(!JSON.stringify(lines[0]).includes('secret-token'));
  assert.ok(!JSON.stringify(lines[0]).includes('pii@example.com'));
  assert.ok(!JSON.stringify(lines[0]).includes('arbitrary-secret-not-a-tot-ref'));
  assert.deepEqual(safeErrorSummary(err), Object.assign(Object.create(null), { code: 'provider_failed', status: 502, requestId: 'req-42' }));
});

// ---------------------------------------------------------------------------
// 2. JWKS strict public allowlist & dual-kid rotation
// ---------------------------------------------------------------------------

test('derivePublicJwk and resolveWorkerSigningConfig strip private fields on primary, previous, and override JWKS', async () => {
  const k1 = await generateEs256Jwk('k-new');
  const k0 = await generateEs256Jwk('k-old');

  const pub1 = derivePublicJwk(k1);
  assert.equal(pub1.kty, 'EC');
  assert.equal(pub1.kid, 'k-new');
  assert.equal(pub1.use, 'sig');
  assert.equal(pub1.alg, 'ES256');
  assert.equal(Object.hasOwn(pub1, 'd'), false);

  // Dual-kid rotation via APP_PRIVATE_JWK + TOT_APP_PREVIOUS_PUBLIC_JWK_JSON
  const cfg = resolveWorkerSigningConfig({
    APP_PRIVATE_JWK: JSON.stringify(k1),
    TOT_APP_PREVIOUS_PUBLIC_JWK_JSON: JSON.stringify(k0), // intentionally includes private `d`
  });
  assert.equal(cfg.keyId, 'k-new');
  assert.equal(cfg.publicJwks.keys.length, 2);
  for (const key of cfg.publicJwks.keys) {
    assert.equal(Object.hasOwn(key, 'd'), false);
    assert.equal(Object.hasOwn(key, 'key_ops'), false);
  }

  // Fallback to legacy TOT_APP_PRIVATE_KEY_JWK
  const legacy = resolveWorkerSigningConfig({ TOT_APP_PRIVATE_KEY_JWK: JSON.stringify(k0) });
  assert.equal(legacy.keyId, 'k-old');
  assert.equal(legacy.publicJwks.keys.length, 1);

  // Explicit TOT_APP_PUBLIC_JWKS_JSON override STILL strips private fields
  const override = resolveWorkerSigningConfig({
    APP_PRIVATE_JWK: JSON.stringify(k1),
    TOT_APP_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [k1] }),
  });
  assert.equal(Object.hasOwn(override.publicJwks.keys[0], 'd'), false);
});

// ---------------------------------------------------------------------------
// 3. Analytics Engine usage attribution
// ---------------------------------------------------------------------------

test('writeUsageDataPoint emits zero-PII points and safely no-ops when unbound', () => {
  assert.equal(USAGE_ANALYTICS_DATASET, 'storefront_hosted_app_usage');
  assert.equal(DEFAULT_COST_CENTER, 'storefront-hosted-apps');
  assert.equal(DEFAULT_OWNER_TEAM, 'storefront-platform');
  assert.equal(hasUsageAnalytics({}), false);
  assert.equal(writeUsageDataPoint({}, { routeOrEvent: 'POST /webhooks', outcome: 'ok' }), false);

  const written = [];
  const env = {
    APP_SLUG: 'example-app',
    WORKER_ENV: 'preview',
    APP_USAGE_ANALYTICS: { writeDataPoint: (pt) => written.push(pt) },
  };
  assert.equal(hasUsageAnalytics(env), true);
  assert.equal(
    writeUsageDataPoint(env, {
      tenantId: 'merchant.example',
      routeOrEvent: 'POST /webhooks',
      outcome: 'ok',
      providerStatus: 201,
      durationMs: 42,
      providerCalls: 2,
      bytesProcessed: 1024,
      errorCount: 0,
    }),
    true,
  );
  assert.deepEqual(written[0], {
    indexes: ['merchant.example'],
    blobs: ['example-app', 'preview', 'POST /webhooks', 'ok', '201'],
    doubles: [42, 2, 1024, 0],
  });

  const fallback = buildUsageDataPoint({ appSlug: 'x', workerEnv: 'production', routeOrEvent: 'cron', outcome: 'ok' });
  assert.deepEqual(fallback.indexes, ['platform']);
  assert.deepEqual(fallback.blobs[4], '');
});

// ---------------------------------------------------------------------------
// 4. Origin isolation, DO naming, FIFO queue, and DO SQLite store
// ---------------------------------------------------------------------------

test('allowedStorefrontOrigins does not merge defaults when explicitly set; doNameForInstall prevents delimiter collisions', () => {
  const previewOnly = { ALLOWED_STOREFRONT_ORIGINS: 'https://storefront.tokenoftrust.store' };
  assert.deepEqual(allowedStorefrontOrigins(previewOnly), ['https://storefront.tokenoftrust.store']);
  assert.equal(resolveAllowedOrigin('https://storefront.tokenoftrust.com', previewOnly), null);
  assert.equal(resolveAllowedOrigin('', previewOnly), null);
  assert.equal(resolveAllowedOrigin(undefined, previewOnly), null);
  // Malformed explicit allowlist / primary origin fails closed (never falls back to defaults)
  assert.deepEqual(allowedStorefrontOrigins({ ALLOWED_STOREFRONT_ORIGINS: 'not-a-url' }), []);
  assert.equal(resolveAllowedOrigin('https://storefront.tokenoftrust.store', { ALLOWED_STOREFRONT_ORIGINS: 'not-a-url' }), null);
  assert.deepEqual(allowedStorefrontOrigins({ STOREFRONT_ORIGIN: 'missing-scheme.example' }), []);

  assert.equal(normalizeInstallEnv('test'), 'test');
  assert.equal(normalizeInstallEnv('production'), 'production');
  assert.equal(normalizeInstallEnv('staging', 'test'), null);

  const keyA = doNameForInstall({ storefrontOrigin: 'https://a.example', tenantId: 't1|test', env: 'test', installId: 'i1' });
  const keyB = doNameForInstall({ storefrontOrigin: 'https://a.example', tenantId: 't1', env: 'test', installId: 'test|i1' });
  assert.notEqual(keyA, keyB);
  assert.throws(() => doNameForInstall({ storefrontOrigin: 'https://a.example', tenantId: 't1', env: 'invalid', installId: 'i1' }));
});

test('createFifoQueue + createDoStateStore + createSeenEventsStore preserve FIFO order and dedup', async () => {
  const enqueue = createFifoQueue();
  const order = [];
  await Promise.all([
    enqueue(async () => {
      await new Promise((r) => setTimeout(r, 15));
      order.push(1);
    }),
    enqueue(async () => {
      order.push(2);
    }),
    enqueue(async () => {
      order.push(3);
    }),
  ]);
  assert.deepEqual(order, [1, 2, 3]);

  let nowMs = 1_000_000;
  const store = createDoStateStore(createMemorySql(), { now: () => nowMs });
  const seen = createSeenEventsStore(store, { now: () => nowMs });
  assert.equal(await seen.claim('evt-1', 60), true);
  assert.equal(await seen.claim('evt-1', 60), false);
  nowMs += 61_000;
  assert.equal(await seen.claim('evt-1', 60), true);
  await seen.release('evt-1');
  assert.equal(await seen.claim('evt-1', 60), true);
});

// ---------------------------------------------------------------------------
// 5. End-to-end Worker + DO lifecycle (health, JWKS, webhooks, config-updated,
//    test-connection, status, alarm, unsigned header rejection, 413 cap)
// ---------------------------------------------------------------------------

test('createHostedWorker + createInstallDurableObject enforce end-to-end security, diagnostics, and attribution', async () => {
  const appJwk = await generateEs256Jwk('k-app-1');
  const sfKey = await generateRsaWebhookKey('sf-wh-1');
  let nowMs = Date.UTC(2026, 11, 17, 18, 0, 0);

  let credFetches = 0;
  let webhookHandled = 0;
  let alarmRan = 0;
  let nextAlarmRequested = false;

  const mockFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/.well-known/tot-app-authorization-metadata')) {
      return new Response(
        JSON.stringify({
          issuer: 'https://storefront.tokenoftrust.store',
          token_endpoint: 'https://storefront.tokenoftrust.store/acme.example/api/apps/oauth/token',
          webhook_signing_keys: { keys: [sfKey.publicJwk] },
        }),
        { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' } },
      );
    }
    if (u.includes('/api/apps/oauth/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-abc', token_type: 'Bearer', expires_in: 300 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('/api/apps/internal/provider-credentials')) {
      assert.equal(init.redirect, 'manual');
      credFetches += 1;
      return new Response(
        JSON.stringify({
          providers: [
            {
              provider: 'example-provider',
              credentialSource: 'tenant',
              schemaVersion: 1,
              keyVersion: credFetches,
              credentials: { PROVIDER_API_KEY: `secret-${credFetches}` },
              config: { MODE: 'readonly' },
              updatedAt: new Date(nowMs).toISOString(),
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  const ExampleInstallDO = createInstallDurableObject({
    service: 'storefront-app-example',
    appSlug: 'example',
    appId: 'com.example.storefront.app',
    provider: 'example-provider',
    async onWebhook() {
      webhookHandled += 1;
      nextAlarmRequested = true;
      return { providerCalls: 1, providerStatus: 200 };
    },
    async nextAlarmAt({ now }) {
      if (!nextAlarmRequested) return null;
      nextAlarmRequested = false;
      return now() + 60_000;
    },
    async onAlarm() {
      alarmRan += 1;
      return { providerCalls: 1, providerStatus: 200 };
    },
    async testConnection({ hydrated }) {
      return {
        ok: true,
        providerCalls: 1,
        providerStatus: 200,
        providerSummary: { mode: hydrated.config.MODE },
      };
    },
  });

  const analyticsPoints = [];
  const logs = [];
  const doInstances = new Map();
  let lastAlarmSet = null;

  const env = {
    APP_SLUG: 'example',
    APP_ID: 'com.example.storefront.app',
    COST_CENTER: 'storefront-hosted-apps',
    OWNER_TEAM: 'storefront-platform',
    WORKER_ENV: 'preview',
    STOREFRONT_ORIGIN: 'https://storefront.tokenoftrust.store',
    ALLOWED_STOREFRONT_ORIGINS: 'https://storefront.tokenoftrust.store',
    DEFAULT_INSTALL_ENV: 'test',
    APP_PRIVATE_JWK: JSON.stringify(appJwk),
    TOT_INSTALL_CLIENTS_JSON: JSON.stringify({ inst_mapped: 'cli_mapped' }),
    CF_VERSION_METADATA: { id: 'ver-1234-abcd' },
    APP_USAGE_ANALYTICS: { writeDataPoint: (pt) => analyticsPoints.push(pt) },
    INSTALL_DO: {
      idFromName: (name) => name,
      get: (id) => {
        if (!doInstances.has(id)) {
          const sql = createMemorySql();
          doInstances.set(
            id,
            new ExampleInstallDO(
              { storage: { sql, setAlarm: async (at) => { lastAlarmSet = at; } } },
              env,
              { fetchImpl: mockFetch, now: () => nowMs, logWrite: (l) => logs.push(JSON.parse(l)) },
            ),
          );
        }
        return doInstances.get(id);
      },
    },
  };

  const worker = createHostedWorker({
    service: 'storefront-app-example',
    appId: 'com.example.storefront.app',
    version: '1.2.3',
    maxBodyBytes: 4096,
    fetchImpl: mockFetch,
    now: () => nowMs,
    logWrite: (l) => logs.push(JSON.parse(l)),
  });

  // 1. GET /health
  const healthRes = await worker.fetch(new Request('https://worker.example.invalid/health'), env);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.deepEqual(health, {
    ok: true,
    service: 'storefront-app-example',
    appId: 'com.example.storefront.app',
    version: '1.2.3',
    cfVersionId: 'ver-1234-abcd',
    env: 'preview',
    jwksReady: true,
    keyCount: 1,
    observability: { analyticsEngine: true, logsEnabled: true },
    checkedAt: new Date(nowMs).toISOString(),
  });

  // 2. GET /.well-known/jwks.json
  const jwksRes = await worker.fetch(new Request('https://worker.example.invalid/.well-known/jwks.json'), env);
  assert.equal(jwksRes.status, 200);
  const jwks = await jwksRes.json();
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].kid, 'k-app-1');
  assert.equal(Object.hasOwn(jwks.keys[0], 'd'), false);

  // 3. Oversized body -> 413
  const bigRes = await worker.fetch(
    new Request('https://worker.example.invalid/webhooks', { method: 'POST', body: 'x'.repeat(5000) }),
    env,
  );
  assert.equal(bigRes.status, 413);

  // 4. Unallowlisted origin -> 403 before JWKS fetch
  const evilBody = JSON.stringify({
    id: 'evt-evil',
    type: 'com.tokenoftrust.storefront.order.created',
    tenantid: 'acme.example',
    appinstallid: 'inst_1',
    storefrontOrigin: 'https://storefront.tokenoftrust.com', // disallowed on preview worker
  });
  const evilReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/webhooks?clientId=cli_1',
    bodyText: evilBody,
    signingKey: sfKey,
    nowMs,
  });
  const evilRes = await worker.fetch(evilReq, env);
  assert.equal(evilRes.status, 403);

  // 4b. Negative RFC 9530 / RFC 9421 checks: missing/mismatched digest -> 400; missing/bad/expired signature -> 401
  const badDigestRes = await worker.fetch(
    new Request('https://worker.example.invalid/webhooks?clientId=cli_1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-digest': 'sha-256=:AAAA:' },
      body: JSON.stringify({ id: 'evt-d', type: 'com.tokenoftrust.storefront.order.created', tenantid: 'acme.example', appinstallid: 'inst_1', env: 'test' }),
    }),
    env,
  );
  assert.equal(badDigestRes.status, 400);

  const validBodyBytes = new TextEncoder().encode(JSON.stringify({ id: 'evt-s', type: 'com.tokenoftrust.storefront.order.created', tenantid: 'acme.example', appinstallid: 'inst_1', env: 'test' }));
  const missingSigRes = await worker.fetch(
    new Request('https://worker.example.invalid/webhooks?clientId=cli_1', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-digest': await contentDigestFor(validBodyBytes) },
      body: validBodyBytes,
    }),
    env,
  );
  assert.equal(missingSigRes.status, 401);

  const expiredReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/webhooks?clientId=cli_1',
    bodyText: JSON.stringify({ id: 'evt-exp', type: 'com.tokenoftrust.storefront.order.created', tenantid: 'acme.example', appinstallid: 'inst_1', env: 'test' }),
    signingKey: sfKey,
    nowMs: nowMs - 10 * 60 * 1000,
  });
  const expiredRes = await worker.fetch(expiredReq, env);
  assert.equal(expiredRes.status, 401);

  // 4c. Cold DO resolves clientId from TOT_INSTALL_CLIENTS_JSON on first request
  const mappedReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/admin/test-connection',
    bodyText: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_mapped', env: 'test' }),
    signingKey: sfKey,
    nowMs,
  });
  const mappedRes = await worker.fetch(mappedReq, env);
  assert.equal(mappedRes.status, 200);
  const mappedBody = await mappedRes.json();
  assert.equal(mappedBody.ok, true);
  credFetches = 0; // reset counter for subsequent assertions

  // 5. Unsigned x-tot-client-id header is NEVER accepted when ?clientId is omitted
  const noClientBody = JSON.stringify({
    id: 'evt-no-client',
    type: 'com.tokenoftrust.storefront.order.created',
    tenantid: 'acme.example',
    appinstallid: 'inst_unregistered',
    env: 'test',
  });
  const noClientReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/webhooks',
    bodyText: noClientBody,
    signingKey: sfKey,
    nowMs,
  });
  noClientReq.headers.set('x-tot-client-id', 'spoofed-client');
  const noClientRes = await worker.fetch(noClientReq, env);
  assert.equal(noClientRes.status, 503);

  // 6. Valid signed webhook with signed ?clientId= -> processed, deduped, alarm scheduled
  const okBody = JSON.stringify({
    id: 'evt-1',
    type: 'com.tokenoftrust.storefront.order.created',
    tenantid: 'acme.example',
    appinstallid: 'inst_1',
    env: 'test',
  });
  const whReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/webhooks?clientId=cli_1',
    bodyText: okBody,
    signingKey: sfKey,
    nowMs,
  });
  const whRes = await worker.fetch(whReq, env);
  assert.equal(whRes.status, 202);
  assert.equal(webhookHandled, 1);
  assert.equal(credFetches, 1);
  assert.equal(lastAlarmSet, nowMs + 60_000);

  // Duplicate event is acknowledged without re-running handler
  const dupReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/webhooks?clientId=cli_1',
    bodyText: okBody,
    signingKey: sfKey,
    nowMs,
  });
  const dupRes = await worker.fetch(dupReq, env);
  assert.equal(dupRes.status, 200);
  assert.deepEqual(await dupRes.json(), { accepted: true, duplicate: true });
  assert.equal(webhookHandled, 1);

  // 7. Signed POST /admin/config-updated evicts credential cache
  const cfgReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/admin/config-updated',
    bodyText: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test', keyVersion: 2 }),
    signingKey: sfKey,
    nowMs,
  });
  const cfgRes = await worker.fetch(cfgReq, env);
  assert.equal(cfgRes.status, 200);

  // 8. Signed POST /admin/test-connection re-hydrates credentials and returns standard diagnostics
  const tcReq = await signStorefrontRequest({
    method: 'POST',
    url: 'https://worker.example.invalid/admin/test-connection',
    bodyText: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test' }),
    signingKey: sfKey,
    nowMs,
  });
  const tcRes = await worker.fetch(tcReq, env);
  assert.equal(tcRes.status, 200);
  const tcBody = await tcRes.json();
  assert.equal(tcBody.ok, true);
  assert.equal(tcBody.provider, 'example-provider');
  assert.equal(tcBody.credentialSource, 'tenant');
  assert.equal(tcBody.keyVersion, 2);
  assert.equal(tcBody.mode, 'readonly');
  assert.equal(credFetches, 2);

  // 9. Alarm runs through DO FIFO queue and updates diagnostics
  const doKey = doNameForInstall({
    storefrontOrigin: 'https://storefront.tokenoftrust.store',
    tenantId: 'acme.example',
    env: 'test',
    installId: 'inst_1',
  });
  await doInstances.get(doKey).alarm();
  assert.equal(alarmRan, 1);

  // 10. Signed GET /admin/status returns common diagnostics shape with zero secrets
  const stReq = await signStorefrontRequest({
    method: 'GET',
    url: 'https://worker.example.invalid/admin/status?tenantId=acme.example&installId=inst_1&env=test',
    signingKey: sfKey,
    nowMs,
  });
  const stRes = await worker.fetch(stReq, env);
  assert.equal(stRes.status, 200);
  const stBody = await stRes.json();
  assert.equal(stBody.configured, true);
  assert.equal(stBody.tenantId, 'acme.example');
  assert.equal(stBody.installId, 'inst_1');
  assert.equal(stBody.hasClientId, true);
  assert.equal(stBody.credentialSource, 'tenant');
  assert.equal(stBody.keyVersion, 2);
  assert.equal(stBody.counts.webhooks, 1);
  assert.equal(stBody.counts.alarms, 1);
  assert.ok(!JSON.stringify(stBody).includes('secret-'));

  // 11. Cron tick writes platform usage point
  await worker.scheduled({ cron: '*/5 * * * *' }, env);
  assert.ok(analyticsPoints.some((pt) => pt.blobs[2] === 'POST /webhooks' && pt.indexes[0] === 'acme.example'));
  assert.ok(analyticsPoints.some((pt) => pt.blobs[2] === 'alarm' && pt.indexes[0] === 'acme.example'));
  assert.ok(analyticsPoints.some((pt) => pt.blobs[2] === 'cron' && pt.indexes[0] === 'platform'));
  assert.ok(logs.every((entry) => !JSON.stringify(entry).includes('secret-')));
});

test('fetchProviderCredentials refuses 3xx redirects fail-closed', async () => {
  const res = await fetchProviderCredentials({
    origin: 'https://storefront.tokenoftrust.store',
    tenant: 'acme.example',
    auth: { getToken: async () => ({ accessToken: 'tok-123' }) },
    provider: 'example-provider',
    fetchImpl: async (_url, init) => {
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 302, headers: { location: 'https://evil.example.net' } });
    },
  });
  assert.equal(res.loaded, false);
  assert.equal(res.reason, 'redirect_refused');
});

test('HostedInstallDO preserves webhook dedup on alarm-schedule failure, rethrows alarm failures for CF retry, and returns 501 when testConnection is absent', async () => {
  const appJwk = await generateEs256Jwk('k-app-retry');
  let nowMs = Date.UTC(2026, 11, 17, 19, 0, 0);
  let webhookCalls = 0;
  let credMode = 'ok';
  let alarmThrow = false;

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/apps/oauth/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-1', token_type: 'Bearer', expires_in: 300 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('/api/apps/internal/provider-credentials')) {
      if (credMode === 'outage') return new Response('unavailable', { status: 503 });
      return new Response(
        JSON.stringify({
          providers: [{ provider: 'demo', credentialSource: 'tenant', keyVersion: 1, credentials: { API_KEY: 'k' }, config: {} }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  const MinimalDO = createInstallDurableObject({
    service: 'storefront-app-demo',
    appSlug: 'demo',
    provider: 'demo',
    async onWebhook() {
      webhookCalls += 1;
      return { providerCalls: 1 };
    },
    async nextAlarmAt() {
      return nowMs + 60_000;
    },
    async onAlarm() {
      if (alarmThrow) throw Object.assign(new Error('boom'), { code: 'provider_timeout' });
      return { providerCalls: 1 };
    },
    // Intentionally omit testConnection to verify fail-closed 501 with 0 providerCalls.
  });

  const points = [];
  const sql = createMemorySql();
  const env = {
    APP_SLUG: 'demo',
    WORKER_ENV: 'preview',
    APP_PRIVATE_JWK: JSON.stringify(appJwk),
    APP_USAGE_ANALYTICS: { writeDataPoint: (p) => points.push(p) },
  };
  const doInst = new MinimalDO(
    {
      storage: {
        sql,
        setAlarm: async () => {
          throw new Error('alarm_quota_exceeded');
        },
      },
    },
    env,
    { fetchImpl: mockFetch, now: () => nowMs, logWrite: () => {} },
  );

  // 1. Alarm schedule failure AFTER handler succeeds must NOT release seenEvents (retry is deduped!)
  const makeWhReq = () =>
    new Request('https://do.invalid/internal/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store',
        'x-tot-tenant-id': 'acme.example',
        'x-tot-install-env': 'test',
        'x-tot-install-id': 'inst_1',
        'x-tot-signed-client-id': 'cli_1',
      },
      body: JSON.stringify({ id: 'evt-once', type: 'com.tokenoftrust.storefront.order.created' }),
    });
  const firstRes = await doInst.fetch(makeWhReq());
  assert.equal(firstRes.status, 202);
  assert.equal(webhookCalls, 1);

  const retryRes = await doInst.fetch(makeWhReq());
  assert.equal(retryRes.status, 200);
  assert.deepEqual(await retryRes.json(), { accepted: true, duplicate: true });
  assert.equal(webhookCalls, 1);

  // 2. Missing adapter.testConnection fails closed with 501 and attributes 0 provider calls
  const tcRes = await doInst.fetch(
    new Request('https://do.invalid/internal/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store' },
      body: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test' }),
    }),
  );
  assert.equal(tcRes.status, 501);
  const tcBody = await tcRes.json();
  assert.equal(tcBody.ok, false);
  assert.equal(tcBody.code, 'test_connection_not_implemented');
  const tcPoint = points.find((p) => p.blobs[2] === 'POST /internal/test-connection');
  assert.equal(tcPoint.doubles[1], 0);

  // 3. Transient credential outage in alarm() rethrows a sanitized error so Cloudflare retries without leaking prose
  doInst.invalidateRuntime();
  credMode = 'outage';
  await assert.rejects(() => doInst.alarm(), (err) => {
    assert.equal(err.name, 'HostedWorkerError');
    assert.equal(err.code, 'http_503');
    assert.equal(err.message, 'http_503');
    return true;
  });

  // 4. Handler exception in alarm() rethrows a sanitized error (never raw provider secret/PII prose)
  credMode = 'ok';
  alarmThrow = true;
  await assert.rejects(() => doInst.alarm(), (err) => {
    assert.equal(err.name, 'HostedWorkerError');
    assert.equal(err.code, 'provider_timeout');
    assert.ok(!err.message.includes('boom'));
    return true;
  });
});

test('HostedInstallDO enforces early 501 without signing key, invalidates runtime on credential refresh, scrubs diagnostics, fails closed on malformed 200 creds, and sanitizes cron/health readiness', async () => {
  const appJwk = await generateEs256Jwk('k-app-sec');
  const otherJwk = await generateEs256Jwk('k-app-sec');
  const publicOnlyJwk = { kty: appJwk.kty, crv: appJwk.crv, x: appJwk.x, y: appJwk.y, kid: 'k-pub-only', use: 'sig', alg: 'ES256' };
  const mismatchedPublicJwk = { kty: otherJwk.kty, crv: otherJwk.crv, x: otherJwk.x, y: otherJwk.y, kid: 'k-app-sec', use: 'sig', alg: 'ES256' };

  // 1. /health reports jwksReady: false for public-only JWK AND when published JWKS cannot verify signatures
  const healthLogs = [];
  const healthWorker = createHostedWorker({
    service: 'storefront-app-demo',
    appId: 'app-demo',
    logWrite: (line) => healthLogs.push(line),
    onScheduled: async () => {
      throw Object.assign(new Error('secret=SUPER_SECRET_CRON_MARKER email=alice@example.com'), { code: 'sync_failed' });
    },
  });
  const pubOnlyHealthRes = await healthWorker.fetch(new Request('https://worker.example.invalid/health'), {
    APP_PRIVATE_JWK: JSON.stringify(publicOnlyJwk),
  });
  assert.equal(pubOnlyHealthRes.status, 200);
  const pubOnlyHealth = await pubOnlyHealthRes.json();
  assert.equal(pubOnlyHealth.jwksReady, false);
  assert.equal(pubOnlyHealth.keyCount, 0);

  const mismatchedHealthRes = await healthWorker.fetch(new Request('https://worker.example.invalid/health'), {
    APP_PRIVATE_JWK: JSON.stringify(appJwk),
    TOT_APP_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [mismatchedPublicJwk] }),
  });
  assert.equal(mismatchedHealthRes.status, 200);
  const mismatchedHealth = await mismatchedHealthRes.json();
  assert.equal(mismatchedHealth.jwksReady, false);

  // 1a. Incompatible advertised alg on published JWKS MUST return jwksReady: false
  const wrongAlgPublicJwk = { kty: appJwk.kty, crv: appJwk.crv, x: appJwk.x, y: appJwk.y, kid: 'k-app-sec', use: 'sig', alg: 'ES384' };
  const wrongAlgHealthRes = await healthWorker.fetch(new Request('https://worker.example.invalid/health'), {
    APP_PRIVATE_JWK: JSON.stringify(appJwk),
    TOT_APP_PUBLIC_JWKS_JSON: JSON.stringify({ keys: [wrongAlgPublicJwk] }),
  });
  assert.equal(wrongAlgHealthRes.status, 200);
  const wrongAlgHealth = await wrongAlgHealthRes.json();
  assert.equal(wrongAlgHealth.jwksReady, false);

  // 1b. Unauthenticated request with forged tot-request-id prose never logs the unvalidated marker
  const spoofReqRes = await healthWorker.fetch(
    new Request('https://worker.example.invalid/admin/status', {
      headers: { 'tot-request-id': 'FORGED PROSE MARKER secret@example.com' },
    }),
    { INSTALL_DO: { idFromName: () => 'id', get: () => ({ fetch: async () => new Response('ok') }) } },
  );
  assert.equal(spoofReqRes.status, 403);
  assert.ok(healthLogs.every((line) => !line.includes('FORGED PROSE MARKER')));

  // 2. scheduled() rethrows sanitized error without leaking raw provider prose
  await assert.rejects(
    () => healthWorker.scheduled({ cron: '*/5 * * * *' }, { APP_SLUG: 'demo' }),
    (err) => {
      assert.equal(err.name, 'HostedWorkerError');
      assert.equal(err.code, 'sync_failed');
      assert.ok(!err.message.includes('SUPER_SECRET_CRON_MARKER'));
      assert.ok(!err.message.includes('alice@example.com'));
      return true;
    },
  );

  // 3. Missing adapter.testConnection returns 501 with 0 providerCalls AND leaves install unconfigured
  const pointsNoAdapter = [];
  const NoAdapterDO = createInstallDurableObject({ service: 'demo', appSlug: 'demo', provider: 'demo' });
  const noAdapterInst = new NoAdapterDO(
    { storage: { sql: createMemorySql() } },
    { APP_SLUG: 'demo', APP_USAGE_ANALYTICS: { writeDataPoint: (p) => pointsNoAdapter.push(p) } },
    { fetchImpl: async () => { throw new Error('must not fetch'); }, logWrite: () => {} },
  );
  const noAdapterRes = await noAdapterInst.fetch(
    new Request('https://do.invalid/internal/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store' },
      body: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test', clientId: 'cli_should_not_save' }),
    }),
  );
  assert.equal(noAdapterRes.status, 501);
  const noAdapterBody = await noAdapterRes.json();
  assert.equal(noAdapterBody.code, 'test_connection_not_implemented');
  assert.equal(pointsNoAdapter.at(-1).doubles[1], 0);
  const noAdapterStatus = await (await noAdapterInst.fetch(new Request('https://do.invalid/internal/status'))).json();
  assert.equal(noAdapterStatus.configured, false);
  assert.equal(noAdapterStatus.hasClientId, false);

  // 4. Credential refresh invalidates cached runtime even when keyVersion/updatedAt are unchanged;
  //    diagnostics scrub secret/PII fields and prevent overriding authoritative contract fields.
  let nowMs = Date.UTC(2026, 11, 17, 20, 0, 0);
  let credGeneration = 1;
  let credMode = 'ok';
  let probeShouldFail = false;
  let statusShouldThrow = false;
  const seenRuntimeKeys = [];

  const mockFetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/apps/oauth/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-1', token_type: 'Bearer', expires_in: 300 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('/api/apps/internal/provider-credentials')) {
      if (credMode === 'malformed_200') {
        return new Response(JSON.stringify({}), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(
        JSON.stringify({
          providers: [
            {
              provider: 'demo',
              credentialSource: 'tenant',
              keyVersion: 1,
              updatedAt: '2026-12-17T20:00:00Z',
              credentials: { API_KEY: `gen-${credGeneration}` },
              config: {},
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    throw new Error(`Unexpected fetch: ${u}`);
  };

  const HardenedDO = createInstallDurableObject({
    service: 'storefront-app-demo',
    appSlug: 'demo',
    provider: 'demo',
    createRuntime({ hydrated }) {
      return { activeKey: hydrated.credentials.API_KEY };
    },
    async onWebhook({ runtime }) {
      seenRuntimeKeys.push(runtime.activeKey);
      return { providerCalls: 1 };
    },
    async testConnection() {
      if (probeShouldFail) {
        return {
          ok: false,
          code: 'auth_rejected',
          status: 401,
          providerStatus: 401,
          error: 'RAW_SECRET_API_KEY_LEAK_12345',
        };
      }
      return {
        ok: true,
        providerCalls: 1,
        providerSummary: {
          ok: false,
          provider: 'spoofed',
          apiKey: 'SECRET_SHOULD_REDACT',
          email: 'customer@example.com',
          message: 'FREE FORM PII PROSE WITH SPACES',
          'free form prose key': 1,
          nested: { contact: 'Jane Doe', 'bad nested key': 2, safeCount: 4 },
          warehousesCount: 3,
        },
      };
    },
    async getStatusDetails() {
      if (statusShouldThrow) {
        throw new Error('RAW_STATUS_EXCEPTION_SECRET');
      }
      return {
        configured: false,
        tenantId: 'spoofed-tenant',
        token: 'SECRET_STATUS_TOKEN',
        message: 'RAW STATUS MESSAGE',
        nested: { contact: 'customer@example.com' },
        queueDepth: 2,
      };
    },
  });

  const analyticsPts = [];
  const hardened = new HardenedDO(
    { storage: { sql: createMemorySql() } },
    {
      APP_SLUG: 'demo',
      WORKER_ENV: 'preview',
      APP_PRIVATE_JWK: JSON.stringify(appJwk),
      APP_USAGE_ANALYTICS: { writeDataPoint: (p) => analyticsPts.push(p) },
    },
    { fetchImpl: mockFetch, now: () => nowMs, credentialTtlMs: 1_000, logWrite: () => {} },
  );

  // First webhook hydrates gen-1
  const wh1 = await hardened.fetch(
    new Request('https://do.invalid/internal/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store',
        'x-tot-tenant-id': 'acme.example',
        'x-tot-install-env': 'test',
        'x-tot-install-id': 'inst_1',
        'x-tot-signed-client-id': 'cli_1',
      },
      body: JSON.stringify({ id: 'evt-gen-1', type: 'com.tokenoftrust.storefront.order.created' }),
    }),
  );
  assert.equal(wh1.status, 202);
  assert.deepEqual(seenRuntimeKeys, ['gen-1']);

  // Advance clock past TTL; Vault now returns gen-2 with same keyVersion/updatedAt -> runtime MUST refresh to gen-2
  nowMs += 2_000;
  credGeneration = 2;
  const wh2 = await hardened.fetch(
    new Request('https://do.invalid/internal/webhook', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store',
        'x-tot-tenant-id': 'acme.example',
        'x-tot-install-env': 'test',
        'x-tot-install-id': 'inst_1',
        'x-tot-signed-client-id': 'cli_1',
      },
      body: JSON.stringify({ id: 'evt-gen-2', type: 'com.tokenoftrust.storefront.order.created' }),
    }),
  );
  assert.equal(wh2.status, 202);
  assert.deepEqual(seenRuntimeKeys, ['gen-1', 'gen-2']);

  // Diagnostics: test-connection success strips secret/PII/prose fields and protects reserved contract keys
  const tcOk = await hardened.fetch(
    new Request('https://do.invalid/internal/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store' },
      body: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test' }),
    }),
  );
  assert.equal(tcOk.status, 200);
  const tcOkBody = await tcOk.json();
  assert.equal(tcOkBody.ok, true);
  assert.equal(tcOkBody.provider, 'demo');
  assert.equal(tcOkBody.warehousesCount, 3);
  assert.equal(tcOkBody.apiKey, undefined);
  assert.equal(tcOkBody.email, undefined);
  assert.equal(tcOkBody.message, undefined);
  assert.deepEqual(tcOkBody.nested, { safeCount: 4 });
  assert.ok(!JSON.stringify(tcOkBody).includes('SECRET_SHOULD_REDACT'));
  assert.ok(!JSON.stringify(tcOkBody).includes('FREE FORM'));
  assert.ok(!JSON.stringify(tcOkBody).includes('free form prose key'));
  assert.ok(!JSON.stringify(tcOkBody).includes('bad nested key'));
  assert.ok(!JSON.stringify(tcOkBody).includes('Jane Doe'));

  // Diagnostics: test-connection refusal never echoes raw adapter error strings
  probeShouldFail = true;
  const tcFail = await hardened.fetch(
    new Request('https://do.invalid/internal/test-connection', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tot-storefront-origin': 'https://storefront.tokenoftrust.store' },
      body: JSON.stringify({ tenantId: 'acme.example', installId: 'inst_1', env: 'test' }),
    }),
  );
  assert.equal(tcFail.status, 401);
  const tcFailBody = await tcFail.json();
  assert.equal(tcFailBody.ok, false);
  assert.equal(tcFailBody.code, 'auth_rejected');
  assert.ok(!JSON.stringify(tcFailBody).includes('RAW_SECRET_API_KEY_LEAK_12345'));

  // Diagnostics: GET /internal/status strips secrets/prose and handles adapter exceptions safely
  const stRes = await hardened.fetch(new Request('https://do.invalid/internal/status', { method: 'GET' }));
  assert.equal(stRes.status, 200);
  const stBody = await stRes.json();
  assert.equal(stBody.configured, true);
  assert.equal(stBody.tenantId, 'acme.example');
  assert.equal(stBody.queueDepth, 2);
  assert.equal(stBody.token, undefined);
  assert.equal(stBody.message, undefined);
  assert.equal(stBody.nested, undefined);
  assert.ok(!JSON.stringify(stBody).includes('SECRET_STATUS_TOKEN'));

  statusShouldThrow = true;
  const stErrRes = await hardened.fetch(new Request('https://do.invalid/internal/status', { method: 'GET' }));
  assert.equal(stErrRes.status, 200);
  const stErrBody = await stErrRes.json();
  assert.equal(stErrBody.configured, true);
  assert.ok(!JSON.stringify(stErrBody).includes('RAW_STATUS_EXCEPTION_SECRET'));
  statusShouldThrow = false;

  // Throwing getter on adapter.getStatusDetails is caught cleanly by handleStatus
  const getterStatusAdapter = {};
  Object.defineProperty(getterStatusAdapter, 'getStatusDetails', {
    get() {
      throw new Error('RAW_GETTER_STATUS_SECRET');
    },
  });
  const GetterStatusDO = createInstallDurableObject(getterStatusAdapter);
  const getterStatusInst = new GetterStatusDO({ storage: { sql: createMemorySql() } }, { APP_SLUG: 'demo' }, { logWrite: () => {} });
  await getterStatusInst.saveMeta({ storefrontOrigin: 'https://storefront.tokenoftrust.store', tenantId: 'acme.example', env: 'test', installId: 'inst_1' });
  const getterStatusRes = await getterStatusInst.fetch(new Request('https://do.invalid/internal/status', { method: 'GET' }));
  assert.equal(getterStatusRes.status, 200);
  const getterStatusBody = await getterStatusRes.json();
  assert.equal(getterStatusBody.configured, true);
  assert.ok(!JSON.stringify(getterStatusBody).includes('RAW_GETTER_STATUS_SECRET'));

  // 5. Malformed HTTP 200 `{}` from provider-credentials fails closed as malformed_credentials_response
  //    and alarm() records error telemetry + rethrows sanitized error (never silently treated as not_configured)
  hardened.invalidateRuntime();
  credMode = 'malformed_200';
  const beforePts = analyticsPts.length;
  await assert.rejects(() => hardened.alarm(), (err) => {
    assert.equal(err.name, 'HostedWorkerError');
    assert.equal(err.code, 'malformed_credentials_response');
    return true;
  });
  assert.equal(analyticsPts.length, beforePts + 1);
  assert.equal(analyticsPts.at(-1).blobs[2], 'alarm');
  assert.equal(analyticsPts.at(-1).blobs[3], 'error');
  assert.equal(analyticsPts.at(-1).doubles[3], 1);

  // 6. alarm() sanitizes metadata-read failures, diagnostics-write failures, and throwing error getters
  //    AND never forwards arbitrary non-HTTP status strings to Analytics Engine
  const storageFailDo = new NoAdapterDO(
    { storage: { sql: createMemorySql() } },
    { APP_SLUG: 'demo', APP_USAGE_ANALYTICS: { writeDataPoint: (p) => analyticsPts.push(p) } },
    { logWrite: () => {} },
  );
  storageFailDo.loadMeta = async () => {
    const weird = new Error('SENSITIVE_STORAGE_FAILURE_PROSE');
    Object.defineProperty(weird, 'status', { value: 'ARBITRARY_SECRET_STATUS_TEXT' });
    throw weird;
  };
  await assert.rejects(() => storageFailDo.alarm(), (err) => {
    assert.equal(err.name, 'HostedWorkerError');
    assert.ok(!err.message.includes('SENSITIVE_STORAGE_FAILURE_PROSE'));
    return true;
  });
  assert.equal(analyticsPts.at(-1).blobs[4], '');

  storageFailDo.loadMeta = async () => ({ clientId: 'cli_1', tenantId: 'acme.example', installId: 'inst_1' });
  storageFailDo.getRuntime = async () => {
    const getterErr = new Error('SENSITIVE_GETTER_PROSE');
    Object.defineProperty(getterErr, 'code', { get() { throw new Error('GETTER_BOOM_SECRET'); } });
    throw getterErr;
  };
  storageFailDo.updateDiagnostics = async () => {
    throw new Error('SENSITIVE_DIAG_WRITE_PROSE');
  };
  await assert.rejects(() => storageFailDo.alarm(), (err) => {
    assert.equal(err.name, 'HostedWorkerError');
    assert.ok(!err.message.includes('SENSITIVE_GETTER_PROSE'));
    assert.ok(!err.message.includes('GETTER_BOOM_SECRET'));
    assert.ok(!err.message.includes('SENSITIVE_DIAG_WRITE_PROSE'));
    return true;
  });
});

// ---------------------------------------------------------------------------
// 6. Offline shell tests for provision.sh.template & deploy.sh.template
// ---------------------------------------------------------------------------

test('provision.sh and deploy.sh templates enforce --env, unknown-flag, top-level guard, and idempotent secret handling', async () => {
  const provSrc = join(CF_HOSTING_DIR, 'provision.sh.template');
  const deploySrc = join(CF_HOSTING_DIR, 'deploy.sh.template');
  const wranglerSrc = join(CF_HOSTING_DIR, 'wrangler.toml.template');

  assert.equal(spawnSync('bash', ['-n', provSrc], { encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync('bash', ['-n', deploySrc], { encoding: 'utf8' }).status, 0);

  // Build an isolated temp repo with stub package.json, wrangler.toml, scripts/, and stub wrangler CLI
  const repo = mkdtempSync(join(tmpdir(), 'cf-hosted-scripts-'));
  mkdirSync(join(repo, 'scripts'));
  mkdirSync(join(repo, 'bin'));
  copyFileSync(provSrc, join(repo, 'scripts/provision.sh'));
  copyFileSync(deploySrc, join(repo, 'scripts/deploy.sh'));
  chmodSync(join(repo, 'scripts/provision.sh'), 0o755);
  chmodSync(join(repo, 'scripts/deploy.sh'), 0o755);

  const validWrangler = readFileSync(wranglerSrc, 'utf8').replaceAll('<slug>', 'demo');
  writeFileSync(join(repo, 'wrangler.toml'), validWrangler);
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'demo-app', scripts: { test: 'node -e "process.exit(0)"' } }));

  // Missing --env or unknown flag -> exit 2
  assert.equal(spawnSync(join(repo, 'scripts/provision.sh'), [], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--bogus'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(join(repo, 'scripts/deploy.sh'), [], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(join(repo, 'scripts/deploy.sh'), ['--env=staging'], { encoding: 'utf8' }).status, 2);

  // Dry-run succeeds for provision.sh with guard intact and zero credentials
  const dryProv = spawnSync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--dry-run'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.equal(dryProv.status, 0, dryProv.stderr);

  // deploy.sh --dry-run fails closed if wrangler binary is unavailable
  const noWranglerDeploy = spawnSync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, WRANGLER_BIN: join(repo, 'bin/nonexistent-wrangler') },
  });
  assert.equal(noWranglerDeploy.status, 1);
  assert.match(noWranglerDeploy.stderr, /wrangler binary not found/);

  // Unset CLOUDFLARE_API_TOKEN on live run -> fail closed (exit 1)
  const noTok = spawnSync(join(repo, 'scripts/provision.sh'), ['--env=preview'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  });
  assert.equal(noTok.status, 1);
  assert.match(noTok.stderr, /CLOUDFLARE_API_TOKEN is required/);

  // Start local stub health/jwks server
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/health') {
      res.end(
        JSON.stringify({
          ok: true,
          service: 'storefront-app-demo',
          env: 'preview',
          cfVersionId: '11111111-2222-3333-4444-555555555555',
          jwksReady: true,
          keyCount: 1,
          observability: { analyticsEngine: true, logsEnabled: true },
        }),
      );
      return;
    }
    if (req.url === '/.well-known/jwks.json') {
      res.end(JSON.stringify({ keys: [{ kty: 'EC', crv: 'P-256', x: 'abc', y: 'def', kid: 'k-1', use: 'sig', alg: 'ES256' }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const healthOrigin = `http://127.0.0.1:${port}`;

  try {
    const stubWrangler = join(repo, 'bin/wrangler');
    const putMarker = join(repo, 'put.json');
    writeFileSync(
      stubWrangler,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = "deploy" ]; then
  if [ "\${STUB_DEPLOY_MODE:-ok}" = "no_version" ]; then
    echo "Deployed without version line"
    exit 0
  elif [ "\${STUB_DEPLOY_MODE:-ok}" = "malformed_version" ]; then
    echo "Current Version ID: 11111111-2222-3333-4444-555555555555INVALID"
    exit 0
  fi
  echo "Current Version ID: 11111111-2222-3333-4444-555555555555"
  exit 0
fi
if [ "$1" = "secret" ] && [ "$2" = "list" ]; then
  if [ "\${STUB_LIST_MODE:-empty}" = "fail" ]; then
    echo "auth error" >&2
    exit 1
  elif [ "\${STUB_LIST_MODE:-empty}" = "malformed" ]; then
    echo '[{}]'
    exit 0
  elif [ "\${STUB_LIST_MODE:-empty}" = "malformed_type" ]; then
    echo '[{"name":"OTHER","type":{}}]'
    exit 0
  elif [ "\${STUB_LIST_MODE:-empty}" = "existing" ]; then
    echo '[{"name":"APP_PRIVATE_JWK","type":"secret_text"}]'
    exit 0
  elif [ "\${STUB_LIST_MODE:-empty}" = "legacy" ]; then
    echo '[{"name":"TOT_APP_PRIVATE_KEY_JWK","type":"secret_text"}]'
    exit 0
  else
    echo '[]'
    exit 0
  fi
fi
if [ "$1" = "secret" ] && [ "$2" = "put" ]; then
  cat > "${putMarker}"
  exit 0
fi
exit 1
`,
    );
    chmodSync(stubWrangler, 0o755);

    // 1. Fails closed when secret list errors or contains malformed entries ([{}] or non-string type)
    for (const mode of ['fail', 'malformed', 'malformed_type']) {
      const listFail = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
        env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_LIST_MODE: mode },
      });
      assert.notEqual(listFail.status, 0);
    }

    // 1b. deploy.sh --dry-run succeeds when wrangler binary is present
    const dryDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH, WRANGLER_BIN: stubWrangler },
    });
    assert.equal(dryDeploy.status, 0, dryDeploy.stderr);

    // 2. Skips key generation when APP_PRIVATE_JWK already exists, and does NOT treat legacy TOT_APP_PRIVATE_KEY_JWK as sufficient
    const skipRes = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_LIST_MODE: 'existing' },
    });
    assert.equal(skipRes.status, 0, skipRes.stderr);
    assert.match(skipRes.stdout, /leaving existing key untouched/);

    const legacyOnlyRes = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_LIST_MODE: 'legacy' },
    });
    assert.equal(legacyOnlyRes.status, 0, legacyOnlyRes.stderr);
    assert.match(legacyOnlyRes.stdout, /Uploaded APP_PRIVATE_JWK secret/);

    // 3. Generates valid ES256 JWK via stdin pipe when absent without printing private `d` field
    const genRes = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_LIST_MODE: 'empty' },
    });
    assert.equal(genRes.status, 0, genRes.stderr);
    const uploaded = JSON.parse(readFileSync(putMarker, 'utf8'));
    assert.equal(uploaded.kty, 'EC');
    assert.equal(uploaded.crv, 'P-256');
    assert.equal(uploaded.alg, 'ES256');
    assert.ok(typeof uploaded.d === 'string' && uploaded.d.length > 10);
    assert.ok(!genRes.stdout.includes(uploaded.d), 'provision.sh must never print private JWK bytes');
    assert.ok(!genRes.stderr.includes(uploaded.d), 'provision.sh must never print private JWK bytes to stderr');

    // 4. deploy.sh succeeds end-to-end and verifies cfVersionId match
    const depRes = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler },
    });
    assert.equal(depRes.status, 0, depRes.stderr);
    assert.match(depRes.stdout, /Deploy verified/);

    // 4b. deploy.sh fails closed when neither --health-url nor a workers.dev URL is present, or Current Version ID is absent
    const noUrlDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview'], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler },
    });
    assert.equal(noUrlDeploy.status, 1);
    assert.match(noUrlDeploy.stderr, /could not determine Worker origin/);

    const noVersionDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_DEPLOY_MODE: 'no_version' },
    });
    assert.equal(noVersionDeploy.status, 1);
    assert.match(noVersionDeploy.stderr, /Current Version ID/);

    // 4c. deploy.sh fails closed on malformed Current Version ID with trailing garbage (no silent truncation)
    const malformedVersionDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', `--health-url=${healthOrigin}`], {
      env: { PATH: process.env.PATH, CLOUDFLARE_API_TOKEN: 'stub-tok', WRANGLER_BIN: stubWrangler, STUB_DEPLOY_MODE: 'malformed_version' },
    });
    assert.equal(malformedVersionDeploy.status, 1);
    assert.match(malformedVersionDeploy.stderr, /Current Version ID/);

    // 5. Missing top-level guard refuses deploy & provision EVEN WHEN [env.preview] has a matching name
    writeFileSync(
      join(repo, 'wrangler.toml'),
      'name = "tot-app-demo-unsafe"\nmain = "worker/index.mjs"\n\n[env.preview]\nname = "tot-app-demo-unconfigured-do-not-deploy"\n',
    );
    const badGuardDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH, WRANGLER_BIN: stubWrangler },
    });
    assert.equal(badGuardDeploy.status, 1);
    assert.match(badGuardDeploy.stderr, /unconfigured-do-not-deploy/);

    const badGuardProv = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH },
    });
    assert.equal(badGuardProv.status, 1);
    assert.match(badGuardProv.stderr, /unconfigured-do-not-deploy/);

    // 5b. Multiline TOML string and quoted keys containing `=` with no root name MUST fail closed
    for (const badToml of [
      'note = """\nname = "tot-app-demo-unconfigured-do-not-deploy"\n"""\nmain = "worker/index.mjs"\n',
      '"a=b" = """\nname = "tot-app-demo-unconfigured-do-not-deploy"\n"""\nmain = "worker/index.mjs"\n',
    ]) {
      writeFileSync(join(repo, 'wrangler.toml'), badToml);
      const multiGuardDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
        env: { PATH: process.env.PATH, WRANGLER_BIN: stubWrangler },
      });
      assert.equal(multiGuardDeploy.status, 1);
      const multiGuardProv = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--dry-run'], {
        env: { PATH: process.env.PATH },
      });
      assert.equal(multiGuardProv.status, 1);
    }

    // 5c. Valid TOML 1.1 \UXXXXXXXX and \xHH escapes in quoted keys pass; raw control chars fail closed
    writeFileSync(
      join(repo, 'wrangler.toml'),
      'name = "tot-app-demo-unconfigured-do-not-deploy"\nvars."A\\U0000003DB" = "ok"\nvars."C\\x3DD" = "ok"\nmain = "worker/index.mjs"\n',
    );
    const unicodeGuardDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH, WRANGLER_BIN: stubWrangler },
    });
    assert.equal(unicodeGuardDeploy.status, 0, unicodeGuardDeploy.stderr);
    const unicodeGuardProv = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH },
    });
    assert.equal(unicodeGuardProv.status, 0, unicodeGuardProv.stderr);

    writeFileSync(
      join(repo, 'wrangler.toml'),
      'name = "tot-app-demo-unconfigured-do-not-deploy"\nvars."bad\x01key" = "no"\nmain = "worker/index.mjs"\n',
    );
    const ctrlGuardDeploy = await runAsync(join(repo, 'scripts/deploy.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH, WRANGLER_BIN: stubWrangler },
    });
    assert.equal(ctrlGuardDeploy.status, 1);
    const ctrlGuardProv = await runAsync(join(repo, 'scripts/provision.sh'), ['--env=preview', '--dry-run'], {
      env: { PATH: process.env.PATH },
    });
    assert.equal(ctrlGuardProv.status, 1);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

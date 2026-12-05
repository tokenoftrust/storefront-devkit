#!/usr/bin/env node
// POS Inventory Sync Connector Recipe (Lightspeed Retail, KORONA POS & Clover):
// 1. Normalizes retail register sales, returns, and stock adjustments from Lightspeed,
//    KORONA POS, and Clover (both webhook and batch payloads) into the closed
//    POST /api/apps/v1/inventory/pos-sync contract while stripping all shopper/cashier PII.
// 2. Maps POS registers and stores to active declared Storefront retail locations
//    (PUT /api/apps/v1/inventory/locations/{locationId}).
// 3. Uses vendored connector-kit (ConnectorAuthClient, WebhookReceiver, ApiClient,
//    deriveIdempotencyKey) for private_key_jwt OAuth, deterministic idempotency keys,
//    bounded retry with Retry-After, 409 conflict/replay handling, and RFC 9421 verification
//    of inbound inventory.changed CloudEvents.
//
// Run offline self-test (zero live credentials, zero network):
//   node index.mjs --self-test
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApiClient,
  ApiError,
  AuthorizationMetadata,
  ConnectorAuthClient,
  WebhookReceiver,
  deriveIdempotencyKey,
} from './vendor/connector-kit/index.js';
import {
  PosMapperError,
  assertClosedPosSyncPayload,
  mapCloverNotification,
  mapPosBatch,
  mapPosWebhook,
} from './src/mappers/index.mjs';

export {
  PosMapperError,
  assertClosedPosSyncPayload,
  isCloverWebhookNotification,
  mapCloverBatch,
  mapCloverNotification,
  mapCloverWebhook,
  mapKoronaBatch,
  mapKoronaWebhook,
  mapLightspeedBatch,
  mapLightspeedWebhook,
  mapPosBatch,
  mapPosWebhook,
  parseCloverWebhookNotification,
  resolveLocationId,
} from './src/mappers/index.mjs';

const KIND_TO_LEDGER_REASON = Object.freeze({
  sale: 'pos_sale',
  return: 'pos_return',
  adjustment: 'pos_adjustment',
});

const MIRROR_BALANCE_MAX = 1_000_000_000;

/**
 * Builds a vendored `ConnectorAuthClient` configured for `private_key_jwt` (no shared client secret).
 */
export function createPosAuthClient({
  origin,
  tenant,
  clientId,
  privateKey,
  kid,
  scopes = ['catalog:read', 'inventory:read', 'inventory:write'],
  fetchImpl = fetch,
}) {
  return new ConnectorAuthClient({
    origin,
    ...(tenant ? { tenant } : {}),
    clientId,
    authMethod: 'private_key_jwt',
    privateKey,
    kid,
    scopes,
    fetch: fetchImpl,
  });
}

/**
 * Derives a deterministic `Idempotency-Key` via vendored connector-kit `deriveIdempotencyKey`,
 * bound to `(tenant, posProvider, externalTxId)` so retries and process restarts replay cleanly.
 */
export async function derivePosSyncIdempotencyKey({ tenant, posProvider, externalTxId }) {
  return deriveIdempotencyKey('pos-sync', tenant ?? 'default', posProvider, externalTxId);
}

function createRequest({ baseUrl, tenant, tenantId, accessToken, auth, fetchImpl, retry, sleep }) {
  const store = tenant ?? tenantId;
  const api = new ApiClient({
    origin: baseUrl,
    ...(store ? { tenant: store } : {}),
    auth: auth ?? { getAccessToken: async () => accessToken },
    ...(retry ? { retry } : {}),
    ...(sleep ? { sleep } : {}),
    fetch: fetchImpl,
  });
  return async function request(method, path, { query, body, idempotencyKey } = {}) {
    try {
      const res = await api.request({ method, path, query, body, idempotencyKey });
      return { status: res.status, ok: true, body: res.body, idempotencyKey: res.idempotencyKey };
    } catch (err) {
      if (err instanceof ApiError) {
        return {
          status: err.status,
          ok: false,
          body: { code: err.code, ...(err.index !== undefined ? { index: err.index } : {}) },
          idempotencyKey: err.idempotencyKey,
        };
      }
      throw err;
    }
  };
}

/**
 * Creates a reusable POS inventory sync connector built on vendored connector-kit `ApiClient`.
 */
export function createPosInventoryConnector({
  baseUrl,
  tenant,
  tenantId,
  accessToken,
  auth,
  fetchImpl = fetch,
  registerToLocationMap = {},
  defaultLocationId,
  retry,
  sleep,
}) {
  const store = tenant ?? tenantId;
  const seenEvents = new Set();
  const latestMirrorBySkuLocation = new Map();
  const request = createRequest({ baseUrl, tenant: store, accessToken, auth, fetchImpl, retry, sleep });

  return {
    upsertLocation(locationId, locationWrite) {
      return request('PUT', `/inventory/locations/${encodeURIComponent(locationId)}`, { body: locationWrite });
    },

    listLocations() {
      return request('GET', '/inventory/locations');
    },

    getInventory({ sku, locationId = 'unspecified' } = {}) {
      return request('GET', '/inventory', { query: { locationId, ...(sku ? { sku } : {}) } });
    },

    /**
     * Posts one validated, closed-schema payload to `POST /api/apps/v1/inventory/pos-sync`
     * with a deterministic `Idempotency-Key`.
     */
    async syncPosPayload(payload, { idempotencyKey } = {}) {
      const validated = assertClosedPosSyncPayload(payload);
      const key =
        idempotencyKey ??
        (await derivePosSyncIdempotencyKey({
          tenant: store,
          posProvider: validated.posProvider,
          externalTxId: validated.externalTxId,
        }));
      return request('POST', '/inventory/pos-sync', { body: validated, idempotencyKey: key });
    },

    /**
     * Normalizes a single POS provider webhook (`lightspeed`, `korona`, or `clover`), strips all
     * shopper/cashier PII, maps register/store -> `locationId`, and posts to `/inventory/pos-sync`.
     */
    async ingestProviderWebhook(provider, rawPayload, options = {}) {
      const payload = mapPosWebhook(provider, rawPayload, {
        registerToLocationMap: options.registerToLocationMap ?? registerToLocationMap,
        defaultLocationId: options.defaultLocationId ?? defaultLocationId,
      });
      const response = await this.syncPosPayload(payload, { idempotencyKey: options.idempotencyKey });
      return { payload, response };
    },

    /**
     * Normalizes a batch of POS transactions for `provider` and posts each atomically with
     * deterministic idempotency keys.
     */
    async ingestProviderBatch(provider, rawBatch, options = {}) {
      const payloads = mapPosBatch(provider, rawBatch, {
        registerToLocationMap: options.registerToLocationMap ?? registerToLocationMap,
        defaultLocationId: options.defaultLocationId ?? defaultLocationId,
      });
      const results = [];
      for (const payload of payloads) {
        const response = await this.syncPosPayload(payload);
        results.push({ payload, response });
      }
      return results;
    },

    /**
     * Bounded adapter for verified Clover app webhook notifications (`{ appId, merchants }`):
     * hydrates `O:<orderId>` / `I:<itemId>` pointers via caller-supplied resolvers, strips all
     * shopper/cashier PII, and posts closed-schema payloads to `POST /api/apps/v1/inventory/pos-sync`.
     */
    async ingestCloverNotification(rawNotification, options = {}) {
      const payloads = await mapCloverNotification(rawNotification, {
        resolveOrder: options.resolveOrder,
        resolveInventoryAdjustment: options.resolveInventoryAdjustment,
        registerToLocationMap: options.registerToLocationMap ?? registerToLocationMap,
        defaultLocationId: options.defaultLocationId ?? defaultLocationId,
        maxMerchants: options.maxMerchants,
        maxEventsPerMerchant: options.maxEventsPerMerchant,
      });
      const results = [];
      for (const payload of payloads) {
        const response = await this.syncPosPayload(payload);
        results.push({ payload, response });
      }
      return results;
    },

    /**
     * Processes a verified inbound `inventory.changed` CloudEvent (deduplicated on `event.id`)
     * so downstream POS caches can reflect online storefront stock changes.
     */
    handleInventoryChangedWebhook(event) {
      if (seenEvents.has(event.id)) {
        return { duplicate: true, sku: event.data?.sku ?? null, locationId: event.data?.locationId ?? null };
      }
      seenEvents.add(event.id);
      const { sku, locationId, balance, available, asOf } = event.data;
      latestMirrorBySkuLocation.set(`${sku}:${locationId}`, { balance, available, asOf });
      return { duplicate: false, sku, locationId, balance, available, asOf };
    },

    getObservedMirror(sku, locationId) {
      return latestMirrorBySkuLocation.get(`${sku}:${locationId}`) ?? null;
    },
  };
}

/**
 * Verifies inbound Storefront CloudEvents (`inventory.changed`, `catalog.product.updated`)
 * using vendored connector-kit `WebhookReceiver` (body digest, RFC 9421 message signatures,
 * replay protection, and tenant isolation).
 */
export function createPosWebhookReceiver({
  origin,
  endpoint,
  connector,
  tenant,
  appInstallId,
  keys = new AuthorizationMetadata({ origin }),
  seenEvents,
}) {
  const receiver = new WebhookReceiver({
    endpoint,
    keys,
    seenEvents,
    ...(tenant ? { tenant } : {}),
    ...(appInstallId ? { appInstallId } : {}),
  });
  return {
    handleRequest: (request) =>
      receiver.handleRequest(request, async (event) => {
        if (event.type === 'com.tokenoftrust.storefront.inventory.changed') {
          connector.handleInventoryChangedWebhook(event);
        }
      }),
  };
}

/**
 * Strictly offline in-memory Storefront gateway simulator implementing the closed
 * `POST /api/apps/v1/inventory/pos-sync` contract (plus location & inventory reads)
 * for `--self-test` and `node --test`.
 */
export function createSimulatedPosGateway() {
  const locations = new Map();
  const catalogSkus = new Set();
  const ledger = new Map(); // `${sku}:${locationId}` -> { balance, version, asOf }
  const receiptsByTx = new Map(); // `${posProvider}:${externalTxId}` -> { bodyHash, response }
  const receiptsByKey = new Map(); // `Idempotency-Key` -> { bodyHash, response }
  const observedRequests = [];
  const injectedFailures = [];

  const json = (status, body, extraHeaders = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extraHeaders },
    });

  return {
    seedSku(sku, locationId, { balance = 0, version = 1 } = {}) {
      catalogSkus.add(sku);
      if (locationId) {
        ledger.set(`${sku}:${locationId}`, { balance, version, asOf: '2026-12-04T18:00:00.000Z' });
      }
    },

    failNextPosSync(status, headers = {}) {
      injectedFailures.push({ status, headers });
    },

    getObservedRequests() {
      return observedRequests.slice();
    },

    getBalance(sku, locationId) {
      return ledger.get(`${sku}:${locationId}`)?.balance ?? 0;
    },

    async fetchImpl(input, init = {}) {
      const url = new URL(input);
      const method = (init.method ?? 'GET').toUpperCase();
      const headers = Object.fromEntries(
        Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      const path = url.pathname.replace(/^(?:\/[^/]+)?\/api\/apps\/v1/, '');

      const locMatch = /^\/inventory\/locations\/([^/]+)$/.exec(path);
      if (method === 'PUT' && locMatch) {
        const locationId = decodeURIComponent(locMatch[1]);
        const body = JSON.parse(init.body);
        const loc = {
          locationId,
          name: body.name,
          kind: body.kind,
          isFulfillable: body.isFulfillable ?? true,
          status: body.status ?? 'active',
          updatedAt: '2026-12-04T18:00:00.000Z',
        };
        locations.set(locationId, loc);
        return json(200, loc);
      }

      if (method === 'GET' && path === '/inventory/locations') {
        return json(200, { items: Array.from(locations.values()) });
      }

      if (method === 'GET' && path === '/inventory') {
        const sku = url.searchParams.get('sku');
        const locationId = url.searchParams.get('locationId') ?? 'unspecified';
        const state = ledger.get(`${sku}:${locationId}`) ?? { balance: 0, version: 1, asOf: '2026-12-04T18:00:00.000Z' };
        return json(200, {
          items: [
            {
              sku,
              available: state.balance > 0,
              quantity: state.balance,
              policy: 'deny',
              mirror: { locationId, balance: state.balance, version: state.version, asOf: state.asOf },
            },
          ],
          pageSize: 50,
          total: 1,
          nextCursor: null,
        });
      }

      if (method === 'POST' && path === '/inventory/pos-sync') {
        const key = headers['idempotency-key'];
        observedRequests.push({ path, idempotencyKey: key, rawBody: init.body });

        if (injectedFailures.length > 0) {
          const nextFailure = injectedFailures.shift();
          return json(nextFailure.status, { code: `http_${nextFailure.status}` }, nextFailure.headers);
        }

        if (!key) return json(400, { code: 'malformed' });
        if (typeof init.body !== 'string' || Buffer.byteLength(init.body, 'utf8') > 131_072) {
          return json(400, { code: 'malformed' });
        }

        let body;
        try {
          body = JSON.parse(init.body);
        } catch {
          return json(400, { code: 'malformed' });
        }

        try {
          assertClosedPosSyncPayload(body);
        } catch (err) {
          if (err instanceof PosMapperError && err.code === 'forbidden_server_field') {
            return json(400, { code: 'server-derived-field' });
          }
          return json(400, { code: 'malformed' });
        }

        const bodyHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
        const txKey = `${body.posProvider}:${body.externalTxId}`;

        const cachedByKey = receiptsByKey.get(key);
        if (cachedByKey) {
          if (cachedByKey.bodyHash !== bodyHash) {
            return json(409, { code: 'idempotency-conflict' });
          }
          return json(200, { ...cachedByKey.response, replayed: true });
        }

        const cachedByTx = receiptsByTx.get(txKey);
        if (cachedByTx) {
          if (cachedByTx.bodyHash !== bodyHash) {
            return json(409, { code: 'idempotency-conflict' });
          }
          receiptsByKey.set(key, cachedByTx);
          return json(200, { ...cachedByTx.response, replayed: true });
        }

        const loc = locations.get(body.locationId);
        if (!loc || loc.status !== 'active') {
          return json(422, { code: 'unknown-location' });
        }

        // Validate all SKUs and resulting balances before mutating (atomic batch rollback).
        const pendingBalances = new Map();
        for (let index = 0; index < body.items.length; index++) {
          const item = body.items[index];
          if (!catalogSkus.has(item.sku)) {
            return json(422, { code: 'unknown-sku', index });
          }
          const k = `${item.sku}:${body.locationId}`;
          const currentBalance = pendingBalances.has(k) ? pendingBalances.get(k) : (ledger.get(k)?.balance ?? 0);
          const nextBalance = currentBalance + item.quantityDelta;
          if ((nextBalance < 0 && item.quantityDelta < 0) || nextBalance > MIRROR_BALANCE_MAX) {
            return json(409, { code: 'balance-out-of-range', index });
          }
          pendingBalances.set(k, nextBalance);
        }

        const asOf = '2026-12-04T18:10:00.000Z';
        const receiptItems = body.items.map((item) => {
          const k = `${item.sku}:${body.locationId}`;
          const current = ledger.get(k) ?? { balance: 0, version: 1, asOf };
          const nextBalance = current.balance + item.quantityDelta;
          ledger.set(k, { balance: nextBalance, version: current.version + 1, asOf });
          return {
            sku: item.sku,
            locationId: body.locationId,
            quantityDelta: item.quantityDelta,
            kind: item.kind,
            reason: KIND_TO_LEDGER_REASON[item.kind],
            balance: nextBalance,
          };
        });

        const response = {
          receiptId: `rcpt_pos_${randomUUID().slice(0, 12)}`,
          posProvider: body.posProvider,
          externalTxId: body.externalTxId,
          ...(body.registerId ? { registerId: body.registerId } : {}),
          locationId: body.locationId,
          asOf,
          replayed: false,
          items: receiptItems,
        };
        const record = { bodyHash, response };
        receiptsByTx.set(txKey, record);
        receiptsByKey.set(key, record);
        return json(201, response);
      }

      return json(404, { code: 'not_found' });
    },
  };
}

function loadFixture(name) {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
}

export async function runSelfTest() {
  const sim = createSimulatedPosGateway();
  const registerToLocationMap = {
    'LS-REG-01': 'retail-flagship-mn',
    'LS-SHOP-MN': 'retail-flagship-mn',
    'KRN-POS-02': 'retail-downtown-wi',
    'STORE-WI-02': 'retail-downtown-wi',
    'CLV-DEV-09': 'retail-flagship-mn',
    'CLV-MERCH-MN': 'retail-flagship-mn',
  };

  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
    registerToLocationMap,
    sleep: async () => {},
  });

  // 1. Declare active retail locations & seed opening balances
  await connector.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  await connector.upsertLocation('retail-downtown-wi', {
    name: 'Example Downtown Retail (WI)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 25, version: 1 });
  sim.seedSku('VAPE-MOD-PRO-200', 'retail-flagship-mn', { balance: 12, version: 1 });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-downtown-wi', { balance: 30, version: 1 });
  sim.seedSku('VAPE-MOD-PRO-200', 'retail-downtown-wi', { balance: 10, version: 1 });

  // 2. Lightspeed sale (with transient 503 retry verifying identical Idempotency-Key reuse) & refund
  sim.failNextPosSync(503);
  const lsSale = await connector.ingestProviderWebhook('lightspeed', loadFixture('lightspeed.sale.json'));
  assert.equal(lsSale.response.status, 201);
  assert.equal(lsSale.payload.locationId, 'retail-flagship-mn');
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 23);

  const lsRefund = await connector.ingestProviderWebhook('lightspeed', loadFixture('lightspeed.refund.json'));
  assert.equal(lsRefund.response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 24);

  // 3. KORONA POS receipt (mixed sale + return) & stock adjustment
  const krnSale = await connector.ingestProviderWebhook('korona', loadFixture('korona.sale.json'));
  assert.equal(krnSale.response.status, 201);
  assert.equal(krnSale.payload.locationId, 'retail-downtown-wi');
  const krnAdj = await connector.ingestProviderWebhook('korona', loadFixture('korona.adjustment.json'));
  assert.equal(krnAdj.response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-downtown-wi'), 25);
  assert.equal(sim.getBalance('VAPE-MOD-PRO-200', 'retail-downtown-wi'), 16);

  // 4. Clover app webhook notification (bounded pointer hydration) & multi-event batch
  const cloverHydratedSale = loadFixture('clover.sale.json');
  const clvNotifResults = await connector.ingestCloverNotification(loadFixture('clover.notification.json'), {
    resolveOrder: async ({ merchantId, orderId }) => {
      assert.equal(merchantId, 'CLV-MERCH-MN');
      assert.equal(orderId, 'ORD-CLV-7710');
      return cloverHydratedSale;
    },
  });
  assert.equal(clvNotifResults.length, 1);
  assert.equal(clvNotifResults[0].response.status, 201);
  assert.match(clvNotifResults[0].payload.occurredAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const clvBatch = await connector.ingestProviderBatch('clover', loadFixture('clover.batch.json'));
  assert.equal(clvBatch.length, 2);
  assert.ok(clvBatch.every((entry) => entry.response.status === 201));

  // 5. Verify deterministic idempotency replay (200, no double-decrement) and 409 conflict
  const balanceBeforeReplay = sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn');
  const lsReplay = await connector.ingestProviderWebhook('lightspeed', loadFixture('lightspeed.sale.json'));
  assert.equal(lsReplay.response.status, 200);
  assert.equal(lsReplay.response.body.replayed, true);
  assert.equal(lsReplay.response.idempotencyKey, lsSale.response.idempotencyKey);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), balanceBeforeReplay);

  const conflictPayload = {
    ...lsSale.payload,
    items: [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -9, kind: 'sale' }],
  };
  const conflictRes = await connector.syncPosPayload(conflictPayload);
  assert.equal(conflictRes.status, 409);
  assert.equal(conflictRes.body.code, 'idempotency-conflict');

  // 6. Verify strict PII stripping across every outbound request sent to the simulated gateway
  for (const req of sim.getObservedRequests()) {
    assert.doesNotMatch(req.rawBody, /@|shopper|cashier|clerk|patron|associate|55501|Credit Card|loyalty/i);
  }

  // 7. Verify inbound webhook signature checks via vendored WebhookReceiver (ephemeral Ed25519 key)
  const { createTestWebhookSigner } = await import('./test/support/signing.mjs');
  const signer = createTestWebhookSigner();
  const endpoint = 'https://pos.integrations.example.com/webhooks/tot-inventory';
  const receiver = createPosWebhookReceiver({
    origin: 'https://store.example.com',
    endpoint,
    connector,
    tenant: 'acme',
    keys: signer.keys,
  });
  const sampleEvent = loadFixture('inventory.changed.cloudevent.json');
  const signedOk = await receiver.handleRequest(signer.signDelivery(sampleEvent, { endpoint }));
  assert.equal(signedOk.status, 202);
  const signedDup = await receiver.handleRequest(signer.signDelivery(sampleEvent, { endpoint }));
  assert.equal(signedDup.status, 200);
  const tamperedRes = await receiver.handleRequest(
    signer.signDelivery({ ...sampleEvent, id: 'evt_pos_tampered' }, { endpoint, tamperBody: true }),
  );
  assert.equal(tamperedRes.status, 400);
  const unsignedRes = await receiver.handleRequest(
    new Request(endpoint, { method: 'POST', body: JSON.stringify(sampleEvent) }),
  );
  assert.equal(unsignedRes.status, 400);
  const wrongTenantRes = await receiver.handleRequest(
    signer.signDelivery(
      { ...sampleEvent, id: 'evt_pos_wrong_tenant', tenantid: 'other', source: '/tenants/other/storefront' },
      { endpoint },
    ),
  );
  assert.equal(wrongTenantRes.status, 403);

  return {
    ok: true,
    providersVerified: ['lightspeed', 'korona', 'clover'],
    locationsMapped: 2,
    outboundRequestsChecked: sim.getObservedRequests().length,
    replayStatus: lsReplay.response.status,
    conflictStatus: conflictRes.status,
    webhookChecks: {
      signedAccepted: signedOk.status,
      replayDeduped: signedDup.status,
      tamperedRejected: tamperedRes.status,
      unsignedRejected: unsignedRes.status,
      wrongTenantRejected: wrongTenantRes.status,
    },
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (process.argv.includes('--self-test') || isMain) {
  const summary = await runSelfTest();
  console.log(JSON.stringify({ event: 'pos-inventory-sync:self-test:passed', ...summary }));
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  createPosAuthClient,
  createPosInventoryConnector,
  createPosWebhookReceiver,
  createSimulatedPosGateway,
  derivePosSyncIdempotencyKey,
  runSelfTest,
} from '../index.mjs';
import { buildChunkedPosSyncPayloads } from '../src/mappers/index.mjs';
import { createTestWebhookSigner } from './support/signing.mjs';

const loadFixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

test('pos-inventory-sync manifest declares least-privilege inventory scopes, private_key_jwt, and strict PII redaction', () => {
  const manifest = JSON.parse(readFileSync(new URL('../tot-app.json', import.meta.url), 'utf8'));
  assert.equal(manifest.contractVersion, '1');
  assert.equal(manifest.id, 'com.example.pos-inventory-sync');
  assert.equal(manifest.installMode, 'external');
  assert.deepEqual(manifest.scopes, ['catalog:read', 'inventory:read', 'inventory:write']);
  assert.equal(manifest.clientAuth.method, 'private_key_jwt');
  assert.match(manifest.clientAuth.jwksUri, /^https:\/\//);
  assert.equal(manifest.retention.piiRedaction, 'strict');
  assert.equal(manifest.webhooks.topics.includes('inventory.changed'), true);
});

test('runSelfTest and CLI --self-test pass completely offline with zero live credentials', async () => {
  const summary = await runSelfTest();
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.providersVerified, ['lightspeed', 'korona', 'clover']);
  assert.equal(summary.replayStatus, 200);
  assert.equal(summary.conflictStatus, 409);
  assert.equal(summary.webhookChecks.signedAccepted, 202);
  assert.equal(summary.webhookChecks.replayDeduped, 200);
  assert.equal(summary.webhookChecks.tamperedRejected, 400);
  assert.equal(summary.webhookChecks.unsignedRejected, 400);
  assert.equal(summary.webhookChecks.wrongTenantRejected, 403);

  const indexPath = fileURLToPath(new URL('../index.mjs', import.meta.url));
  const stdout = execFileSync(process.execPath, [indexPath, '--self-test'], { encoding: 'utf8' });
  const parsed = JSON.parse(stdout.trim());
  assert.equal(parsed.event, 'pos-inventory-sync:self-test:passed');
  assert.equal(parsed.ok, true);
});

test('deterministic idempotency key, 429/503 retry key reuse, 200 replay, and 409 idempotency-conflict', async () => {
  const keyA = await derivePosSyncIdempotencyKey({
    tenant: 'acme',
    posProvider: 'lightspeed',
    externalTxId: 'ls-900142',
  });
  const keyB = await derivePosSyncIdempotencyKey({
    tenant: 'acme',
    posProvider: 'lightspeed',
    externalTxId: 'ls-900142',
  });
  const keyOtherTenant = await derivePosSyncIdempotencyKey({
    tenant: 'other',
    posProvider: 'lightspeed',
    externalTxId: 'ls-900142',
  });
  assert.equal(keyA, keyB);
  assert.notEqual(keyA, keyOtherTenant);
  assert.match(keyA, /^pos-sync-[0-9a-f]{48}$/);

  const sim = createSimulatedPosGateway();
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
    registerToLocationMap: { 'LS-REG-01': 'retail-flagship-mn' },
    sleep: async () => {},
  });
  await connector.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 20 });
  sim.seedSku('VAPE-MOD-PRO-200', 'retail-flagship-mn', { balance: 10 });

  // Inject a 429 with Retry-After followed by 503 -> ApiClient retries with the exact same Idempotency-Key
  sim.failNextPosSync(429, { 'retry-after': '0' });
  sim.failNextPosSync(503);
  const first = await connector.ingestProviderWebhook('lightspeed', loadFixture('lightspeed.sale.json'));
  assert.equal(first.response.status, 201);
  assert.equal(first.response.idempotencyKey, keyA);

  const reqs = sim.getObservedRequests();
  assert.equal(reqs.length, 3);
  assert.ok(reqs.every((r) => r.idempotencyKey === keyA));

  // Replay yields 200 without decrementing balance again
  const replay = await connector.ingestProviderWebhook('lightspeed', loadFixture('lightspeed.sale.json'));
  assert.equal(replay.response.status, 200);
  assert.equal(replay.response.body.replayed, true);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 18);

  // Different body under same (posProvider, externalTxId) fails closed with 409 idempotency-conflict
  const conflict = await connector.syncPosPayload({
    ...first.payload,
    items: [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -7, kind: 'sale' }],
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'idempotency-conflict');
});

test('unknown SKU, archived location, and negative resulting stock roll back atomically without clamping', async () => {
  const sim = createSimulatedPosGateway();
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
  });
  await connector.upsertLocation('retail-active', {
    name: 'Example Active Retail',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  await connector.upsertLocation('retail-archived', {
    name: 'Example Archived Retail',
    kind: 'retail',
    isFulfillable: false,
    status: 'archived',
  });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-active', { balance: 2 });

  // Archived location refused with 422 unknown-location
  const archivedRes = await connector.syncPosPayload({
    posProvider: 'korona',
    externalTxId: 'korona-arch-1',
    locationId: 'retail-archived',
    occurredAt: '2026-12-04T18:00:00.000Z',
    items: [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -1, kind: 'sale' }],
  });
  assert.equal(archivedRes.status, 422);
  assert.equal(archivedRes.body.code, 'unknown-location');

  // Mixed valid + unknown SKU rolls back entire batch (balance stays 2)
  const unknownSkuRes = await connector.syncPosPayload({
    posProvider: 'korona',
    externalTxId: 'korona-badsku-1',
    locationId: 'retail-active',
    occurredAt: '2026-12-04T18:00:00.000Z',
    items: [
      { sku: 'VAPE-POD-MINT-4PK', quantityDelta: -1, kind: 'sale' },
      { sku: 'UNKNOWN-SKU-999', quantityDelta: -1, kind: 'sale' },
    ],
  });
  assert.equal(unknownSkuRes.status, 422);
  assert.equal(unknownSkuRes.body.code, 'unknown-sku');
  assert.equal(unknownSkuRes.body.index, 1);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-active'), 2);

  // Negative resulting stock refuses with 409 balance-out-of-range (never clamps)
  const overdrawRes = await connector.syncPosPayload({
    posProvider: 'clover',
    externalTxId: 'clv-overdraw-1',
    locationId: 'retail-active',
    occurredAt: '2026-12-04T18:00:00.000Z',
    items: [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -5, kind: 'sale' }],
  });
  assert.equal(overdrawRes.status, 409);
  assert.equal(overdrawRes.body.code, 'balance-out-of-range');
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-active'), 2);
});

test('vendored WebhookReceiver enforces Ed25519 signatures, expiry, replay guard, and tenant isolation', async () => {
  const signer = createTestWebhookSigner();
  const endpoint = 'https://pos.integrations.example.com/webhooks/tot-inventory';
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: createSimulatedPosGateway().fetchImpl,
  });
  const receiver = createPosWebhookReceiver({
    origin: 'https://store.example.com',
    endpoint,
    connector,
    tenant: 'acme',
    keys: signer.keys,
  });
  const fixture = loadFixture('inventory.changed.cloudevent.json');

  assert.equal((await receiver.handleRequest(signer.signDelivery({ ...fixture, id: 'evt_pos_ed_1' }, { endpoint }))).status, 202);
  assert.deepEqual(connector.getObservedMirror('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), {
    balance: 18,
    available: 18,
    asOf: '2026-12-04T18:10:00.000Z',
  });
  assert.equal((await receiver.handleRequest(signer.signDelivery({ ...fixture, id: 'evt_pos_ed_1' }, { endpoint }))).status, 200);
  assert.equal(
    (await receiver.handleRequest(signer.signDelivery({ ...fixture, id: 'evt_pos_exp' }, { endpoint, created: Math.floor(Date.now() / 1000) - 600 }))).status,
    401,
  );
  assert.equal(
    (await receiver.handleRequest(signer.signDelivery({ ...fixture, id: 'evt_pos_other', tenantid: 'other', source: '/tenants/other/storefront' }, { endpoint }))).status,
    403,
  );
});

test('createPosAuthClient signs private_key_jwt assertions offline via vendored ConnectorAuthClient', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const privateJwk = { ...privateKey.export({ format: 'jwk' }), kid: 'pos-key-1', alg: 'ES256' };
  let capturedForm = '';
  const auth = createPosAuthClient({
    origin: 'https://store.example.com',
    tenant: 'acme',
    clientId: 'app_pos_example_01',
    privateKey: privateJwk,
    kid: 'pos-key-1',
    fetchImpl: async (_url, init) => {
      capturedForm = String(init.body);
      return new Response(
        JSON.stringify({ access_token: 'EXAMPLE_ACCESS_TOKEN', token_type: 'Bearer', expires_in: 900 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const token = await auth.getAccessToken();
  assert.equal(token, 'EXAMPLE_ACCESS_TOKEN');
  assert.match(capturedForm, /client_assertion_type=urn%3Aietf%3Aparams%3Aoauth%3Aclient-assertion-type%3Ajwt-bearer/);
  assert.doesNotMatch(capturedForm, /client_secret=/);
});

test('chunked 128-char transaction ids sharing a 125-char prefix never collide, stay deterministic on retry, and stay domain-separated from unchunked ids', async () => {
  const sharedPrefix = 'a'.repeat(125);
  const txA = `${sharedPrefix}001`;
  const txB = `${sharedPrefix}002`;
  assert.equal(txA.length, 128);
  assert.equal(txB.length, 128);

  const items251 = Array.from({ length: 251 }, (_, i) => ({
    sku: `SKU-${i + 1}`,
    quantityDelta: -1,
    kind: 'sale',
  }));
  const base = {
    posProvider: 'lightspeed',
    locationId: 'retail-flagship-mn',
    occurredAt: '2026-12-04T18:00:00.000Z',
  };

  const chunksA1 = buildChunkedPosSyncPayloads({ ...base, externalTxId: txA }, items251);
  const chunksA2 = buildChunkedPosSyncPayloads({ ...base, externalTxId: txA }, items251);
  const chunksB = buildChunkedPosSyncPayloads({ ...base, externalTxId: txB }, items251);

  assert.equal(chunksA1.length, 2);
  assert.equal(chunksB.length, 2);
  for (const chunk of [...chunksA1, ...chunksB]) {
    assert.ok(chunk.externalTxId.length <= 128);
    assert.match(chunk.externalTxId, /^chk:[A-Za-z0-9._:-]+:[0-9a-f]{32}:p[12]$/);
  }

  // Distinct 128-char transactions produce distinct chunk externalTxIds and distinct Idempotency-Keys
  assert.notEqual(chunksA1[0].externalTxId, chunksB[0].externalTxId);
  assert.notEqual(chunksA1[1].externalTxId, chunksB[1].externalTxId);
  const keyA1 = await derivePosSyncIdempotencyKey({ tenant: 'acme', posProvider: 'lightspeed', externalTxId: chunksA1[0].externalTxId });
  const keyB1 = await derivePosSyncIdempotencyKey({ tenant: 'acme', posProvider: 'lightspeed', externalTxId: chunksB[0].externalTxId });
  assert.notEqual(keyA1, keyB1);

  // Retrying the exact same transaction reproduces identical chunk ids and Idempotency-Keys
  assert.equal(chunksA1[0].externalTxId, chunksA2[0].externalTxId);
  assert.equal(chunksA1[1].externalTxId, chunksA2[1].externalTxId);
  const keyA1Retry = await derivePosSyncIdempotencyKey({ tenant: 'acme', posProvider: 'lightspeed', externalTxId: chunksA2[0].externalTxId });
  assert.equal(keyA1, keyA1Retry);

  // Domain separation: unchunked id never collides with chunked id
  const unchunked = buildChunkedPosSyncPayloads({ ...base, externalTxId: 'ls-tx-100' }, [items251[0]]);
  const chunkedSameBase = buildChunkedPosSyncPayloads({ ...base, externalTxId: 'ls-tx-100' }, items251);
  assert.equal(unchunked[0].externalTxId, 'ls-tx-100');
  assert.notEqual(unchunked[0].externalTxId, chunkedSameBase[0].externalTxId);
  assert.notEqual(
    await derivePosSyncIdempotencyKey({ tenant: 'acme', posProvider: 'lightspeed', externalTxId: unchunked[0].externalTxId }),
    await derivePosSyncIdempotencyKey({ tenant: 'acme', posProvider: 'lightspeed', externalTxId: chunkedSameBase[0].externalTxId }),
  );
});

test('ingestCloverNotification hydrates real Clover pointer notifications and posts idempotently without PII', async () => {
  const sim = createSimulatedPosGateway();
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
    registerToLocationMap: { 'CLV-DEV-09': 'retail-flagship-mn', 'CLV-MERCH-MN': 'retail-flagship-mn' },
  });
  await connector.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 15 });
  sim.seedSku('VAPE-MOD-PRO-200', 'retail-flagship-mn', { balance: 8 });

  const notification = loadFixture('clover.notification.json');
  const hydrated = loadFixture('clover.sale.json');
  const first = await connector.ingestCloverNotification(notification, {
    resolveOrder: async () => hydrated,
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 13);

  // Re-delivery of same Clover pointer notification replays idempotently with 200 and no double decrement
  const second = await connector.ingestCloverNotification(notification, {
    resolveOrder: async () => hydrated,
  });
  assert.equal(second.length, 1);
  assert.equal(second[0].response.status, 200);
  assert.equal(second[0].response.body.replayed, true);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 13);
});

test('Clover open -> paid -> duplicate -> partial refunds -> duplicate lifecycle never collides or decrements open carts', async () => {
  const sim = createSimulatedPosGateway();
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
    registerToLocationMap: { 'CLV-MERCH-MN': 'retail-flagship-mn' },
  });
  await connector.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  sim.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 20 });

  const makeNotif = (type, ts) => ({
    appId: 'APP-EXAMPLE-01',
    merchants: {
      'CLV-MERCH-MN': [
        { objectId: 'IC:CAT-EXAMPLE', type: 'UPDATE', ts: ts - 10 },
        { objectId: 'O:ORD-LIFE-1', type, ts },
      ],
    },
  });

  // 1. O: CREATE with open/OPEN order is suppressed (0 outbound requests, balance unchanged at 20)
  const openRes = await connector.ingestCloverNotification(makeNotif('CREATE', 1796407000000), {
    resolveOrder: async () => ({
      id: 'ORD-LIFE-1',
      state: 'open',
      paymentState: 'OPEN',
      createdTime: 1796407000000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 3 }] },
    }),
  });
  assert.equal(openRes.length, 0);
  assert.equal(sim.getObservedRequests().length, 0);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 20);

  // 2. O: UPDATE once PAID posts sale (-3 -> balance 17)
  const paidOrder = {
    id: 'ORD-LIFE-1',
    state: 'locked',
    paymentState: 'PAID',
    createdTime: 1796407000000,
    lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 3 }] },
  };
  const paidRes = await connector.ingestCloverNotification(makeNotif('UPDATE', 1796407100000), {
    resolveOrder: async () => paidOrder,
  });
  assert.equal(paidRes.length, 1);
  assert.equal(paidRes[0].payload.externalTxId, 'clv:CLV-MERCH-MN:sale:ORD-LIFE-1');
  assert.equal(paidRes[0].response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 17);

  // 3. Duplicate PAID notification replays 200 idempotently (balance stays 17)
  const paidDupRes = await connector.ingestCloverNotification(makeNotif('UPDATE', 1796407105000), {
    resolveOrder: async () => paidOrder,
  });
  assert.equal(paidDupRes[0].response.status, 200);
  assert.equal(paidDupRes[0].response.body.replayed, true);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 17);

  // 4. First partial refund record REF-1 (1 unit returned -> sale replays 200, refund REF-1 commits 201 -> balance 18)
  const partialRefund1 = {
    ...paidOrder,
    paymentState: 'PARTIALLY_REFUNDED',
    refunds: {
      elements: [
        {
          id: 'REF-1',
          createdTime: 1796407200000,
          lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
        },
      ],
    },
  };
  const ref1Res = await connector.ingestCloverNotification(makeNotif('UPDATE', 1796407200000), {
    resolveOrder: async () => partialRefund1,
  });
  assert.equal(ref1Res.length, 2);
  assert.equal(ref1Res[0].response.status, 200); // sale replayed
  assert.equal(ref1Res[1].payload.externalTxId, 'clv:CLV-MERCH-MN:refund:ORD-LIFE-1:REF-1');
  assert.equal(ref1Res[1].response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 18);

  // 5. Second separate refund record REF-2 (2 units returned -> sale & REF-1 replay 200, REF-2 commits 201 -> balance 20)
  const partialRefund2 = {
    ...paidOrder,
    paymentState: 'REFUNDED',
    refunds: {
      elements: [
        ...partialRefund1.refunds.elements,
        {
          id: 'REF-2',
          createdTime: 1796407300000,
          lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 2 }] },
        },
      ],
    },
  };
  const ref2Res = await connector.ingestCloverNotification(makeNotif('UPDATE', 1796407300000), {
    resolveOrder: async () => partialRefund2,
  });
  assert.equal(ref2Res.length, 3);
  assert.equal(ref2Res[0].response.status, 200); // sale replayed
  assert.equal(ref2Res[1].response.status, 200); // REF-1 replayed
  assert.equal(ref2Res[2].payload.externalTxId, 'clv:CLV-MERCH-MN:refund:ORD-LIFE-1:REF-2');
  assert.equal(ref2Res[2].response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 20);

  // 6. Duplicate final refund delivery replays all 3 with 200 (balance stays 20)
  const ref2DupRes = await connector.ingestCloverNotification(makeNotif('UPDATE', 1796407305000), {
    resolveOrder: async () => partialRefund2,
  });
  assert.ok(ref2DupRes.every((entry) => entry.response.status === 200 && entry.response.body.replayed === true));
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 20);

  // 7. Full-order refunded flag without separate refund records also never collides with sale
  const fullRefundSimple = await connector.ingestCloverNotification(
    {
      appId: 'APP-EXAMPLE-01',
      merchants: { 'CLV-MERCH-MN': [{ objectId: 'O:ORD-LIFE-2', type: 'UPDATE', ts: 1796407400000 }] },
    },
    {
      resolveOrder: async () => ({
        id: 'ORD-LIFE-2',
        state: 'locked',
        paymentState: 'PAID',
        createdTime: 1796407400000,
        lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 2 }] },
      }),
    },
  );
  assert.equal(fullRefundSimple[0].response.status, 201);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 18);

  const fullRefundAfter = await connector.ingestCloverNotification(
    {
      appId: 'APP-EXAMPLE-01',
      merchants: { 'CLV-MERCH-MN': [{ objectId: 'O:ORD-LIFE-2', type: 'UPDATE', ts: 1796407450000 }] },
    },
    {
      resolveOrder: async () => ({
        id: 'ORD-LIFE-2',
        state: 'locked',
        paymentState: 'REFUNDED',
        createdTime: 1796407400000,
        modifiedTime: 1796407450000,
        lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 2, refunded: true }] },
        refunds: {
          elements: [
            {
              id: 'REF-FULL-2',
              createdTime: 1796407450000,
              lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 2 }] },
            },
          ],
        },
      }),
    },
  );
  assert.equal(fullRefundAfter.length, 2);
  assert.equal(fullRefundAfter[0].response.status, 200); // sale replayed
  assert.equal(fullRefundAfter[1].payload.externalTxId, 'clv:CLV-MERCH-MN:refund:ORD-LIFE-2:REF-FULL-2');
  assert.equal(fullRefundAfter[1].response.status, 201);
  assert.notEqual(fullRefundAfter[1].response.idempotencyKey, fullRefundSimple[0].response.idempotencyKey);
  assert.equal(sim.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 20);
});

test('Clover flag-only cumulative refund snapshots fail closed with clover_refund_hydration_required instead of colliding and losing later items', async () => {
  const sim = createSimulatedPosGateway();
  const connector = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: sim.fetchImpl,
    registerToLocationMap: { 'CLV-MERCH-MN': 'retail-flagship-mn' },
  });
  await connector.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  sim.seedSku('SKU-A', 'retail-flagship-mn', { balance: 10 });
  sim.seedSku('SKU-B', 'retail-flagship-mn', { balance: 10 });

  const notif = (ts) => ({
    appId: 'APP-EXAMPLE-01',
    merchants: { 'CLV-MERCH-MN': [{ objectId: 'O:ORD-CUMUL-1', type: 'UPDATE', ts }] },
  });

  // 1. Paid order with lines A and B commits cleanly (-1 each -> 9, 9)
  const paid = await connector.ingestCloverNotification(notif(1796407000000), {
    resolveOrder: async () => ({
      id: 'ORD-CUMUL-1',
      state: 'locked',
      paymentState: 'PAID',
      createdTime: 1796407000000,
      lineItems: {
        elements: [
          { item: { sku: 'SKU-A' }, quantity: 1, refunded: false },
          { item: { sku: 'SKU-B' }, quantity: 1, refunded: false },
        ],
      },
    }),
  });
  assert.equal(paid[0].response.status, 201);
  assert.equal(sim.getBalance('SKU-A', 'retail-flagship-mn'), 9);
  assert.equal(sim.getBalance('SKU-B', 'retail-flagship-mn'), 9);

  // 2. Flag-only PARTIALLY_REFUNDED (A flagged, NO discrete refund records) fails closed instructing resolver to expand refunds
  await assert.rejects(
    () =>
      connector.ingestCloverNotification(notif(1796407100000), {
        resolveOrder: async () => ({
          id: 'ORD-CUMUL-1',
          state: 'locked',
          paymentState: 'PARTIALLY_REFUNDED',
          createdTime: 1796407000000,
          lineItems: {
            elements: [
              { item: { sku: 'SKU-A' }, quantity: 1, refunded: true },
              { item: { sku: 'SKU-B' }, quantity: 1, refunded: false },
            ],
          },
        }),
      }),
    (err) => err.code === 'clover_refund_hydration_required' && /expand=refunds/.test(err.message),
  );

  // 3. Flag-only REFUNDED (A and B flagged, NO discrete refund records) also fails closed (never conflicts/drops B)
  await assert.rejects(
    () =>
      connector.ingestCloverNotification(notif(1796407200000), {
        resolveOrder: async () => ({
          id: 'ORD-CUMUL-1',
          state: 'locked',
          paymentState: 'REFUNDED',
          createdTime: 1796407000000,
          lineItems: {
            elements: [
              { item: { sku: 'SKU-A' }, quantity: 1, refunded: true },
              { item: { sku: 'SKU-B' }, quantity: 1, refunded: true },
            ],
          },
        }),
      }),
    (err) => err.code === 'clover_refund_hydration_required',
  );

  // 3b. Amount-only partial refund record ({ id: 'REFUNDFIXTURE', amount: 100 }, no refund lineItems)
  //     and top-level refundId without refund-scoped lines both fail closed with ZERO invented returns
  await assert.rejects(
    () =>
      connector.ingestCloverNotification(notif(1796407210000), {
        resolveOrder: async () => ({
          id: 'ORD-CUMUL-1',
          state: 'locked',
          paymentState: 'PARTIALLY_REFUNDED',
          createdTime: 1796407000000,
          lineItems: {
            elements: [
              { item: { sku: 'SKU-A' }, quantity: 1 },
              { item: { sku: 'SKU-B' }, quantity: 1 },
            ],
          },
          refunds: { elements: [{ id: 'REFUNDFIXTURE', amount: 100 }] },
        }),
      }),
    (err) => err.code === 'clover_refund_hydration_required',
  );
  await assert.rejects(
    () =>
      connector.ingestCloverNotification(notif(1796407220000), {
        resolveOrder: async () => ({
          id: 'ORD-CUMUL-1',
          state: 'locked',
          paymentState: 'REFUNDED',
          refunded: true,
          refundId: 'REFUNDFIXTURE',
          createdTime: 1796407000000,
          lineItems: {
            elements: [
              { item: { sku: 'SKU-A' }, quantity: 1 },
              { item: { sku: 'SKU-B' }, quantity: 1 },
            ],
          },
        }),
      }),
    (err) => err.code === 'clover_refund_hydration_required',
  );
  assert.equal(sim.getBalance('SKU-A', 'retail-flagship-mn'), 9);
  assert.equal(sim.getBalance('SKU-B', 'retail-flagship-mn'), 9);

  // 4. Properly hydrated discrete refund records REF-A then REF-B post cleanly without conflict or double-restock
  const hydratedRefA = await connector.ingestCloverNotification(notif(1796407100000), {
    resolveOrder: async () => ({
      id: 'ORD-CUMUL-1',
      state: 'locked',
      paymentState: 'PARTIALLY_REFUNDED',
      createdTime: 1796407000000,
      lineItems: {
        elements: [
          { item: { sku: 'SKU-A' }, quantity: 1, refunded: true },
          { item: { sku: 'SKU-B' }, quantity: 1, refunded: false },
        ],
      },
      refunds: {
        elements: [
          { id: 'REF-A', createdTime: 1796407100000, lineItems: { elements: [{ item: { sku: 'SKU-A' }, quantity: 1 }] } },
        ],
      },
    }),
  });
  assert.equal(hydratedRefA[0].response.status, 200); // sale replayed
  assert.equal(hydratedRefA[1].response.status, 201); // REF-A committed
  assert.equal(sim.getBalance('SKU-A', 'retail-flagship-mn'), 10);
  assert.equal(sim.getBalance('SKU-B', 'retail-flagship-mn'), 9);

  const hydratedRefAB = await connector.ingestCloverNotification(notif(1796407200000), {
    resolveOrder: async () => ({
      id: 'ORD-CUMUL-1',
      state: 'locked',
      paymentState: 'REFUNDED',
      createdTime: 1796407000000,
      lineItems: {
        elements: [
          { item: { sku: 'SKU-A' }, quantity: 1, refunded: true },
          { item: { sku: 'SKU-B' }, quantity: 1, refunded: true },
        ],
      },
      refunds: {
        elements: [
          { id: 'REF-A', createdTime: 1796407100000, lineItems: { elements: [{ item: { sku: 'SKU-A' }, quantity: 1 }] } },
          { id: 'REF-B', createdTime: 1796407200000, lineItems: { elements: [{ item: { sku: 'SKU-B' }, quantity: 1 }] } },
        ],
      },
    }),
  });
  assert.equal(hydratedRefAB[0].response.status, 200); // sale replayed
  assert.equal(hydratedRefAB[1].response.status, 200); // REF-A replayed (no double-restock!)
  assert.equal(hydratedRefAB[2].response.status, 201); // REF-B committed (never lost!)
  assert.equal(sim.getBalance('SKU-A', 'retail-flagship-mn'), 10);
  assert.equal(sim.getBalance('SKU-B', 'retail-flagship-mn'), 10);
});

test('Clover historical line.refunded:true with discrete refund record preserves sale -1 leg in both live and refund-first replay without double-restock or 409 conflict', async () => {
  // Scenario A: live order PAID first, then PARTIALLY_REFUNDED with line.refunded:true + discrete refund record
  const simLive = createSimulatedPosGateway();
  const connLive = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: simLive.fetchImpl,
    registerToLocationMap: { 'CLV-MERCH-MN': 'retail-flagship-mn' },
  });
  await connLive.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  simLive.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 10 });

  const paidSnapshot = {
    id: 'ORD-HIST-1',
    state: 'locked',
    paymentState: 'PAID',
    createdTime: 1796407000000,
    lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1, refunded: false }] },
  };
  const refundedSnapshot = {
    id: 'ORD-HIST-1',
    state: 'locked',
    paymentState: 'PARTIALLY_REFUNDED',
    createdTime: 1796407000000,
    modifiedTime: 1796407100000,
    lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1, refunded: true }] },
    refunds: {
      elements: [
        {
          id: 'REF-HIST-1',
          createdTime: 1796407100000,
          lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
        },
      ],
    },
  };
  const notif = (ts) => ({
    appId: 'APP-EXAMPLE-01',
    merchants: { 'CLV-MERCH-MN': [{ objectId: 'O:ORD-HIST-1', type: 'UPDATE', ts }] },
  });

  const livePaid = await connLive.ingestCloverNotification(notif(1796407000000), {
    resolveOrder: async () => paidSnapshot,
  });
  assert.equal(livePaid.length, 1);
  assert.equal(livePaid[0].response.status, 201);
  assert.deepEqual(livePaid[0].payload.items, [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -1, kind: 'sale' }]);
  assert.equal(simLive.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 9);

  const liveRefund = await connLive.ingestCloverNotification(notif(1796407100000), {
    resolveOrder: async () => refundedSnapshot,
  });
  assert.equal(liveRefund.length, 2);
  // Sale leg stays -1 (replays 200 without 409 conflict!), refund leg posts +1 (201) -> net balance 10
  assert.deepEqual(liveRefund[0].payload.items, [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: -1, kind: 'sale' }]);
  assert.equal(liveRefund[0].response.status, 200);
  assert.equal(liveRefund[0].response.body.replayed, true);
  assert.deepEqual(liveRefund[1].payload.items, [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: 1, kind: 'return' }]);
  assert.equal(liveRefund[1].response.status, 201);
  assert.equal(simLive.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 10);

  // Scenario B: refund snapshot arrives FIRST (out-of-order), followed by delayed PAID snapshot & duplicate refund
  const simRefundFirst = createSimulatedPosGateway();
  const connRefundFirst = createPosInventoryConnector({
    baseUrl: 'https://store.example.com',
    tenant: 'acme',
    accessToken: 'EXAMPLE_TOKEN',
    fetchImpl: simRefundFirst.fetchImpl,
    registerToLocationMap: { 'CLV-MERCH-MN': 'retail-flagship-mn' },
  });
  await connRefundFirst.upsertLocation('retail-flagship-mn', {
    name: 'Example Flagship Retail (MN)',
    kind: 'retail',
    isFulfillable: true,
    status: 'active',
  });
  simRefundFirst.seedSku('VAPE-POD-MINT-4PK', 'retail-flagship-mn', { balance: 10 });

  const firstRefundArrival = await connRefundFirst.ingestCloverNotification(notif(1796407100000), {
    resolveOrder: async () => refundedSnapshot,
  });
  assert.equal(firstRefundArrival.length, 2);
  assert.equal(firstRefundArrival[0].response.status, 201); // original -1 sale committed (10 -> 9)
  assert.equal(firstRefundArrival[1].response.status, 201); // +1 return committed (9 -> 10, NO double-restock to 12!)
  assert.equal(simRefundFirst.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 10);

  // Delayed PAID snapshot replays 200 with zero balance drift
  const delayedPaid = await connRefundFirst.ingestCloverNotification(notif(1796407000000), {
    resolveOrder: async () => paidSnapshot,
  });
  assert.equal(delayedPaid[0].response.status, 200);
  assert.equal(delayedPaid[0].response.body.replayed, true);
  assert.equal(simRefundFirst.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 10);

  // Duplicate refund snapshot replays both legs 200 with zero balance drift
  const dupRefund = await connRefundFirst.ingestCloverNotification(notif(1796407105000), {
    resolveOrder: async () => refundedSnapshot,
  });
  assert.ok(dupRefund.every((entry) => entry.response.status === 200 && entry.response.body.replayed === true));
  assert.equal(simRefundFirst.getBalance('VAPE-POD-MINT-4PK', 'retail-flagship-mn'), 10);
});

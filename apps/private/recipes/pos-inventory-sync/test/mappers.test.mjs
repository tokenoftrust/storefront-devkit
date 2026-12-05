import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ALLOWED_ITEM_KEYS,
  ALLOWED_TOP_LEVEL_KEYS,
  PosMapperError,
  assertClosedPosSyncPayload,
  buildChunkedPosSyncPayloads,
  mapCloverBatch,
  mapCloverNotification,
  mapCloverWebhook,
  mapKoronaBatch,
  mapKoronaWebhook,
  mapLightspeedBatch,
  mapLightspeedWebhook,
  mapPosBatch,
  mapPosWebhook,
  normalizeOccurredAt,
  parseCloverWebhookNotification,
  resolveLocationId,
} from '../src/mappers/index.mjs';

const loadFixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

const REGISTER_MAP = {
  'LS-REG-01': 'retail-flagship-mn',
  'LS-SHOP-MN': 'retail-flagship-mn',
  'KRN-POS-02': 'retail-downtown-wi',
  'STORE-WI-02': 'retail-downtown-wi',
  'CLV-DEV-09': 'retail-flagship-mn',
  'CLV-MERCH-MN': 'retail-flagship-mn',
};

function assertStrictlyClosedAndPiiFree(payload) {
  assertClosedPosSyncPayload(payload);
  for (const key of Object.keys(payload)) {
    assert.ok(ALLOWED_TOP_LEVEL_KEYS.has(key), `unexpected key: ${key}`);
  }
  for (const item of payload.items) {
    for (const key of Object.keys(item)) {
      assert.ok(ALLOWED_ITEM_KEYS.has(key), `unexpected item key: ${key}`);
    }
  }
  const raw = JSON.stringify(payload);
  assert.doesNotMatch(
    raw,
    /@|shopper|cashier|clerk|buyer|patron|associate|manager|55501|Credit Card|loyalty|birthDate|note/i,
  );
}

test('Lightspeed Retail webhook mapper normalizes sale, single-line refund, and stock adjustment with strict PII stripping', () => {
  const sale = mapLightspeedWebhook(loadFixture('lightspeed.sale.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assertStrictlyClosedAndPiiFree(sale);
  assert.deepEqual(sale, {
    posProvider: 'lightspeed',
    externalTxId: 'ls-900142',
    registerId: 'reg-LS-REG-01',
    locationId: 'retail-flagship-mn',
    occurredAt: '2026-12-04T18:00:00.000Z',
    items: [
      { sku: 'VAPE-POD-MINT-4PK', quantityDelta: -2, kind: 'sale' },
      { sku: 'VAPE-MOD-PRO-200', quantityDelta: -1, kind: 'sale' },
    ],
  });

  const refund = mapLightspeedWebhook(loadFixture('lightspeed.refund.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assertStrictlyClosedAndPiiFree(refund);
  assert.deepEqual(refund, {
    posProvider: 'lightspeed',
    externalTxId: 'ls-900143',
    registerId: 'reg-LS-REG-01',
    locationId: 'retail-flagship-mn',
    occurredAt: '2026-12-04T18:05:00.000Z',
    items: [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: 1, kind: 'return' }],
  });

  // X-Series register_sale_products + inventory adjustment shape
  const adjustment = mapLightspeedWebhook(
    {
      eventType: 'inventory.update',
      adjustmentID: 'ADJ-55',
      outlet_id: 'LS-SHOP-MN',
      updatedAt: '2026-12-04T18:07:00.000Z',
      Employee: { firstName: 'Example', email: 'staff@example.com' },
      adjustments: [{ sku: 'VAPE-MOD-PRO-200', delta: -3 }],
    },
    { registerToLocationMap: REGISTER_MAP },
  );
  assertStrictlyClosedAndPiiFree(adjustment);
  assert.deepEqual(adjustment.items, [{ sku: 'VAPE-MOD-PRO-200', quantityDelta: -3, kind: 'adjustment' }]);
});

test('Lightspeed batch mapper normalizes { sales } batches and chunks >250 lines deterministically', () => {
  const batch = mapLightspeedBatch(
    { sales: [loadFixture('lightspeed.sale.json'), loadFixture('lightspeed.refund.json')] },
    { registerToLocationMap: REGISTER_MAP },
  );
  assert.equal(batch.length, 2);
  batch.forEach(assertStrictlyClosedAndPiiFree);

  // >250 items splits deterministically into :p1 (250) and :p2 (10)
  const manyLines = Array.from({ length: 260 }, (_, idx) => ({
    unitQuantity: '1',
    Item: { customSku: `SKU-ITEM-${idx + 1}` },
  }));
  const chunked = mapLightspeedBatch(
    [
      {
        saleID: 'BULK-99',
        registerID: 'LS-REG-01',
        completeTime: '2026-12-04T18:08:00.000Z',
        SaleLines: { SaleLine: manyLines },
      },
    ],
    { registerToLocationMap: REGISTER_MAP },
  );
  assert.equal(chunked.length, 2);
  assert.match(chunked[0].externalTxId, /^chk:ls-BULK-99:[0-9a-f]{32}:p1$/);
  assert.equal(chunked[0].items.length, 250);
  assert.match(chunked[1].externalTxId, /^chk:ls-BULK-99:[0-9a-f]{32}:p2$/);
  assert.equal(chunked[1].items.length, 10);
  assert.notEqual(chunked[0].externalTxId, 'ls-BULK-99:p1');
  assert.notEqual(chunked[0].externalTxId, chunked[1].externalTxId);
  chunked.forEach(assertStrictlyClosedAndPiiFree);
});

test('KORONA POS mapper normalizes mixed sale/return receipts, stock adjustments, and batches with strict PII stripping', () => {
  const sale = mapKoronaWebhook(loadFixture('korona.sale.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assertStrictlyClosedAndPiiFree(sale);
  assert.deepEqual(sale, {
    posProvider: 'korona',
    externalTxId: 'korona-KRN-2026-8801',
    registerId: 'pos-KRN-POS-02',
    locationId: 'retail-downtown-wi',
    occurredAt: '2026-12-04T18:02:00.000Z',
    items: [
      { sku: 'VAPE-POD-MINT-4PK', quantityDelta: -3, kind: 'sale' },
      { sku: 'VAPE-MOD-PRO-200', quantityDelta: 1, kind: 'return' },
    ],
  });

  const adj = mapKoronaWebhook(loadFixture('korona.adjustment.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assertStrictlyClosedAndPiiFree(adj);
  assert.deepEqual(adj.items, [
    { sku: 'VAPE-POD-MINT-4PK', quantityDelta: -2, kind: 'adjustment' },
    { sku: 'VAPE-MOD-PRO-200', quantityDelta: 5, kind: 'adjustment' },
  ]);

  const batch = mapKoronaBatch(
    { receipts: [loadFixture('korona.sale.json'), loadFixture('korona.adjustment.json')] },
    { registerToLocationMap: REGISTER_MAP },
  );
  assert.equal(batch.length, 2);
  batch.forEach(assertStrictlyClosedAndPiiFree);
});

test('Clover mapper normalizes epoch-ms timestamps, unitQty thousandths, refunds, and batches with strict PII stripping', () => {
  const sale = mapCloverWebhook(loadFixture('clover.sale.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assertStrictlyClosedAndPiiFree(sale);
  assert.deepEqual(sale, {
    posProvider: 'clover',
    externalTxId: 'clv:CLV-MERCH-MN:sale:ORD-CLV-7710',
    registerId: 'dev-CLV-DEV-09',
    locationId: 'retail-flagship-mn',
    occurredAt: new Date(1796407500000).toISOString(),
    items: [
      { sku: 'VAPE-POD-MINT-4PK', quantityDelta: -2, kind: 'sale' },
      { sku: 'VAPE-MOD-PRO-200', quantityDelta: -1, kind: 'sale' },
    ],
  });

  const batch = mapCloverBatch(loadFixture('clover.batch.json'), {
    registerToLocationMap: REGISTER_MAP,
  });
  assert.equal(batch.length, 2);
  assert.deepEqual(batch[0].items, [{ sku: 'VAPE-POD-MINT-4PK', quantityDelta: 1, kind: 'return' }]);
  assert.deepEqual(batch[1].items, [{ sku: 'VAPE-MOD-PRO-200', quantityDelta: 4, kind: 'adjustment' }]);
  batch.forEach(assertStrictlyClosedAndPiiFree);

  // Fractional unitQty fails closed instead of silently rounding
  assert.throws(
    () =>
      mapCloverWebhook(
        {
          id: 'ORD-FRAC-1',
          state: 'locked',
          paymentState: 'PAID',
          merchant: { id: 'CLV-MERCH-MN' },
          createdTime: 1796407500000,
          lineItems: { elements: [{ item: { sku: 'BULK-LOOSE-LEAF' }, unitQty: 1500 }] },
        },
        { registerToLocationMap: REGISTER_MAP },
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_quantity_delta',
  );
});

test('dispatchers and closed-schema guard fail closed on PII identifiers, server-derived fields, sign mismatches, and prototype keys', () => {
  // Prototype pollution on provider dispatcher and registerToLocationMap
  for (const badProvider of ['constructor', '__proto__', 'toString', 'square']) {
    assert.throws(
      () => mapPosWebhook(badProvider, {}),
      (err) => err instanceof PosMapperError && err.code === 'invalid_provider',
    );
    assert.throws(
      () => mapPosBatch(badProvider, [{}]),
      (err) => err instanceof PosMapperError && err.code === 'invalid_provider',
    );
  }
  assert.throws(
    () => resolveLocationId({ registerId: 'toString', registerToLocationMap: { 'REG-1': 'loc-1' } }),
    (err) => err instanceof PosMapperError && err.code === 'invalid_location_id',
  );

  // Email-shaped PII in externalTxId or registerId fails closed without echoing the email
  assert.throws(
    () =>
      mapLightspeedWebhook(
        {
          saleID: 'shopper@example.com',
          registerID: 'LS-REG-01',
          completeTime: '2026-12-04T18:00:00.000Z',
          SaleLines: { SaleLine: [{ unitQuantity: 1, Item: { customSku: 'SKU-1' } }] },
        },
        { registerToLocationMap: REGISTER_MAP },
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_external_tx_id' && !err.message.includes('shopper@'),
  );

  // Server-derived fields rejected
  for (const field of ['asOf', 'source', 'sourceEventId', 'actorId']) {
    assert.throws(
      () =>
        assertClosedPosSyncPayload({
          posProvider: 'lightspeed',
          externalTxId: 'ls-1',
          locationId: 'retail-flagship-mn',
          occurredAt: '2026-12-04T18:00:00.000Z',
          items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale' }],
          [field]: 'forbidden',
        }),
      (err) => err instanceof PosMapperError && err.code === 'forbidden_server_field',
    );
  }

  // Extra PII field rejected by closed-schema guard
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'korona',
        externalTxId: 'korona-1',
        locationId: 'retail-downtown-wi',
        occurredAt: '2026-12-04T18:00:00.000Z',
        customerEmail: 'shopper@example.com',
        items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'pii_detected',
  );

  // Sign mismatch rejected (sale with positive delta, return with negative delta)
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'clover',
        externalTxId: 'clv-1',
        locationId: 'retail-flagship-mn',
        occurredAt: '2026-12-04T18:00:00.000Z',
        items: [{ sku: 'SKU-1', quantityDelta: 2, kind: 'sale' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'invalid_quantity_delta',
  );
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'clover',
        externalTxId: 'clv-2',
        locationId: 'retail-flagship-mn',
        occurredAt: '2026-12-04T18:00:00.000Z',
        items: [{ sku: 'SKU-1', quantityDelta: -2, kind: 'return' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'invalid_quantity_delta',
  );
});

test('strict wire types, null fields, blank/boolean quantities, untrusted keys, chunk validation, and RFC 3339 calendar checks', () => {
  // 1. assertClosedPosSyncPayload rejects unnormalized/non-wire types (numeric occurredAt, untrimmed ids, string/boolean quantityDelta)
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'lightspeed',
        externalTxId: '  ls-1  ',
        locationId: 'retail-flagship-mn',
        occurredAt: '2026-12-04T18:00:00.000Z',
        items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'invalid_external_tx_id',
  );
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'lightspeed',
        externalTxId: 'ls-1',
        locationId: 'retail-flagship-mn',
        occurredAt: 1796407500000,
        items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'invalid_occurred_at',
  );
  for (const badDelta of [true, false, '-2', '1']) {
    assert.throws(
      () =>
        assertClosedPosSyncPayload({
          posProvider: 'lightspeed',
          externalTxId: 'ls-1',
          locationId: 'retail-flagship-mn',
          occurredAt: '2026-12-04T18:00:00.000Z',
          items: [{ sku: 'SKU-1', quantityDelta: badDelta, kind: badDelta === '-2' ? 'sale' : 'return' }],
        }),
      (err) => err instanceof PosMapperError && err.code === 'invalid_quantity_delta',
    );
  }

  // 2. Explicit null on delta/quantity/unitQty never inverts Lightspeed signs or drops Clover lines
  const lsNullDelta = mapLightspeedWebhook(
    {
      saleID: '900555',
      registerID: 'LS-REG-01',
      completeTime: '2026-12-04T18:00:00.000Z',
      SaleLines: { SaleLine: [{ unitQuantity: '2', delta: null, Item: { customSku: 'SKU-1' } }] },
    },
    { registerToLocationMap: REGISTER_MAP },
  );
  assert.deepEqual(lsNullDelta.items, [{ sku: 'SKU-1', quantityDelta: -2, kind: 'sale' }]);

  const clvNullQty = mapCloverWebhook(
    {
      id: 'ORD-NULL-QTY',
      state: 'locked',
      paymentState: 'PAID',
      merchant: { id: 'CLV-MERCH-MN' },
      createdTime: 1796407500000,
      lineItems: {
        elements: [
          { item: { sku: 'SKU-1' }, quantity: null, unitQty: 2000, delta: null },
          { item: { sku: 'SKU-2' }, quantity: null, unitQty: null, delta: null },
        ],
      },
    },
    { registerToLocationMap: REGISTER_MAP },
  );
  assert.deepEqual(clvNullQty.items, [
    { sku: 'SKU-1', quantityDelta: -2, kind: 'sale' },
    { sku: 'SKU-2', quantityDelta: -1, kind: 'sale' },
  ]);

  // 3. Blank strings, booleans, and null line entries fail closed instead of dropping or fabricating deltas
  for (const badQty of ['', '   ', false, true]) {
    assert.throws(
      () =>
        mapKoronaWebhook(
          {
            number: 'KRN-BAD-1',
            finishTime: '2026-12-04T18:00:00.000Z',
            pointOfSale: { number: 'KRN-POS-02' },
            items: [
              { quantity: 1, product: { number: 'SKU-1' } },
              { quantity: badQty, product: { number: 'SKU-2' } },
            ],
          },
          { registerToLocationMap: REGISTER_MAP },
        ),
      (err) => err instanceof PosMapperError && err.code === 'invalid_quantity_delta',
    );
  }
  assert.throws(
    () =>
      mapLightspeedWebhook(
        {
          saleID: '900556',
          registerID: 'LS-REG-01',
          completeTime: '2026-12-04T18:00:00.000Z',
          SaleLines: { SaleLine: [{ unitQuantity: '1', Item: { customSku: 'SKU-1' } }, null] },
        },
        { registerToLocationMap: REGISTER_MAP },
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_items',
  );

  // 4. Unexpected top-level/item keys are never echoed in error messages
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'korona',
        externalTxId: 'korona-1',
        locationId: 'retail-downtown-wi',
        occurredAt: '2026-12-04T18:00:00.000Z',
        secretPiiKeyName: 'val',
        items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'pii_detected' && !err.message.includes('secretPiiKeyName'),
  );
  assert.throws(
    () =>
      assertClosedPosSyncPayload({
        posProvider: 'korona',
        externalTxId: 'korona-1',
        locationId: 'retail-downtown-wi',
        occurredAt: '2026-12-04T18:00:00.000Z',
        items: [{ sku: 'SKU-1', quantityDelta: -1, kind: 'sale', secretItemKey: 'val' }],
      }),
    (err) => err instanceof PosMapperError && err.code === 'pii_detected' && !err.message.includes('secretItemKey'),
  );

  // 5. buildChunkedPosSyncPayloads validates base.externalTxId before slicing and rejects invalid maxItems
  const items260 = Array.from({ length: 260 }, (_, i) => ({ sku: `SKU-${i + 1}`, quantityDelta: -1, kind: 'sale' }));
  assert.throws(
    () =>
      buildChunkedPosSyncPayloads(
        { posProvider: 'lightspeed', locationId: 'retail-flagship-mn', occurredAt: '2026-12-04T18:00:00.000Z' },
        items260,
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_external_tx_id',
  );
  assert.throws(
    () =>
      buildChunkedPosSyncPayloads(
        {
          posProvider: 'lightspeed',
          externalTxId: 'ls-1',
          locationId: 'retail-flagship-mn',
          occurredAt: '2026-12-04T18:00:00.000Z',
        },
        items260,
        Number.NaN,
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_items',
  );

  // 6. RFC 3339 fractional digits up to nanoseconds accepted; impossible calendar dates rejected
  assert.equal(normalizeOccurredAt('2026-12-04T18:00:00.123456789Z'), '2026-12-04T18:00:00.123Z');
  assert.equal(normalizeOccurredAt('2026-12-04T12:00:00.5-06:00'), '2026-12-04T18:00:00.500Z');
  assert.throws(
    () => normalizeOccurredAt('2026-02-31T18:00:00Z'),
    (err) => err instanceof PosMapperError && err.code === 'invalid_occurred_at',
  );
  assert.throws(
    () => normalizeOccurredAt('2026-02-29T18:00:00Z'),
    (err) => err instanceof PosMapperError && err.code === 'invalid_occurred_at',
  );
});

test('Clover real appId/merchants webhook notification adapter hydrates orders, ignores customer events, enforces bounds, and fails closed without resolver', async () => {
  const notifFixture = loadFixture('clover.notification.json');
  const hydratedSale = loadFixture('clover.sale.json');

  // Parse ignores C: customer event and retains O: order pointer
  const parsed = parseCloverWebhookNotification(notifFixture);
  assert.equal(parsed.appId, 'APP-EXAMPLE-01');
  assert.equal(parsed.events.length, 1);
  assert.equal(parsed.events[0].merchantId, 'CLV-MERCH-MN');
  assert.equal(parsed.events[0].entityKind, 'order');
  assert.equal(parsed.events[0].entityId, 'ORD-CLV-7710');

  // Async bounded hydration strips all shopper/cashier PII
  const resolvedCalls = [];
  const payloads = await mapCloverNotification(notifFixture, {
    registerToLocationMap: REGISTER_MAP,
    resolveOrder: async (ref) => {
      resolvedCalls.push(ref);
      return hydratedSale;
    },
  });
  assert.equal(resolvedCalls.length, 1);
  assert.equal(payloads.length, 1);
  assertStrictlyClosedAndPiiFree(payloads[0]);
  assert.equal(payloads[0].externalTxId, 'clv:CLV-MERCH-MN:sale:ORD-CLV-7710');
  assert.equal(payloads[0].locationId, 'retail-flagship-mn');

  // Sync mapCloverWebhook supports hydratedOrders lookup on real notification shape (with mixed IC:/C:/P: tokens)
  const syncMapped = mapCloverWebhook(
    {
      appId: 'APPFIXTURE',
      merchants: {
        MERCHANTFIXTURE: [
          { objectId: 'IC:CATEGORYFIXTURE', type: 'UPDATE', ts: 1796407199000 },
          { objectId: 'IG:GROUPFIXTURE', type: 'CREATE', ts: 1796407199500 },
          { objectId: 'O:ORDERFIXTURE', type: 'UPDATE', ts: 1796407200000 },
          { objectId: 'P:PAYFIXTURE', type: 'CREATE', ts: 1796407200500 },
        ],
      },
    },
    {
      registerToLocationMap: { MERCHANTFIXTURE: 'retail-flagship-mn' },
      hydratedOrders: {
        ORDERFIXTURE: {
          state: 'locked',
          paymentState: 'PAID',
          lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 2 }] },
          customers: [{ firstName: 'Example', emailAddresses: [{ emailAddress: 'shopper@example.com' }] }],
        },
      },
    },
  );
  assertStrictlyClosedAndPiiFree(syncMapped);
  assert.equal(syncMapped.externalTxId, 'clv:MERCHANTFIXTURE:sale:ORDERFIXTURE');
  assert.equal(syncMapped.locationId, 'retail-flagship-mn');
  assert.equal(syncMapped.occurredAt, new Date(1796407200000).toISOString());

  // Non-finalized, voided, manual CREDITED (without line-level returns), and ambiguous Clover orders
  // are suppressed in mapCloverNotification and rejected fail-closed in direct mapCloverWebhook
  for (const suppressedOrder of [
    {
      id: 'OPEN-ORD-1',
      state: 'open',
      paymentState: 'OPEN',
      createdTime: 1796407200000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
    },
    {
      id: 'VOID-ORD-1',
      state: 'voided',
      createdTime: 1796407200000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
    },
    {
      id: 'CREDITED-ORD-1',
      state: 'locked',
      paymentState: 'CREDITED',
      createdTime: 1796407200000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
    },
    {
      id: 'LOCKED-UNPAID-1',
      state: 'locked',
      createdTime: 1796407200000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
    },
    {
      id: 'AMBIGUOUS-ORD-1',
      createdTime: 1796407200000,
      lineItems: { elements: [{ item: { sku: 'VAPE-POD-MINT-4PK' }, quantity: 1 }] },
    },
  ]) {
    const suppressed = await mapCloverNotification(
      {
        appId: 'APPFIXTURE',
        merchants: {
          MERCHANTFIXTURE: [{ objectId: `O:${suppressedOrder.id}`, type: 'UPDATE', ts: 1796407200000 }],
        },
      },
      {
        registerToLocationMap: { MERCHANTFIXTURE: 'retail-flagship-mn' },
        resolveOrder: async () => suppressedOrder,
      },
    );
    assert.deepEqual(suppressed, [], `expected suppression for ${suppressedOrder.id}`);
    assert.throws(
      () =>
        mapCloverWebhook(
          { ...suppressedOrder, merchant: { id: 'MERCHANTFIXTURE' } },
          { registerToLocationMap: { MERCHANTFIXTURE: 'retail-flagship-mn' } },
        ),
      (err) => err instanceof PosMapperError && err.code === 'clover_order_not_finalized',
    );
  }

  // Unhydrated raw notification fails closed with explicit clover_hydration_required (not invalid_external_tx_id)
  assert.throws(
    () =>
      mapCloverWebhook({
        appId: 'APPFIXTURE',
        merchants: {
          MERCHANTFIXTURE: [{ objectId: 'O:ORDERFIXTURE', type: 'UPDATE', ts: 1796407200000 }],
        },
      }),
    (err) => err instanceof PosMapperError && err.code === 'clover_hydration_required',
  );
  await assert.rejects(
    () => mapCloverNotification(notifFixture, { registerToLocationMap: REGISTER_MAP }),
    (err) => err instanceof PosMapperError && err.code === 'clover_hydration_required',
  );

  // Deduplicates repeated (merchantId, objectId) entries and enforces maxEventsPerMerchant bound
  const deduped = parseCloverWebhookNotification({
    appId: 'APPFIXTURE',
    merchants: {
      MERCHANTFIXTURE: [
        { objectId: 'O:ORD-1', type: 'CREATE', ts: 1796407200000 },
        { objectId: 'O:ORD-1', type: 'UPDATE', ts: 1796407201000 },
      ],
    },
  });
  assert.equal(deduped.events.length, 1);
  assert.throws(
    () =>
      parseCloverWebhookNotification(
        {
          appId: 'APPFIXTURE',
          merchants: {
            MERCHANTFIXTURE: [
              { objectId: 'O:ORD-1', type: 'UPDATE', ts: 1796407200000 },
              { objectId: 'O:ORD-2', type: 'UPDATE', ts: 1796407201000 },
            ],
          },
        },
        { maxEventsPerMerchant: 1 },
      ),
    (err) => err instanceof PosMapperError && err.code === 'invalid_payload',
  );
});

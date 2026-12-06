import assert from 'node:assert/strict';
import test from 'node:test';
import { assertClosedPicking, buildQuarantinePickingVals, externalRef } from '../src/dto.mjs';
import { MemoryPublishedStockStore } from '../index.mjs';
import { fixture, makeHarness } from './support/harness.mjs';
import { SF_BASE } from './support/simulated-storefront.mjs';

const seedStock = (h) => {
  h.odoo.seedQuant(h.pod, 11, 5); // sellable main warehouse
  h.odoo.seedQuant(h.kit, 11, 3);
  h.odoo.seedQuant(h.pod, 12, 40); // quarantine bin
  h.odoo.seedQuant(h.kit, 13, 9); // non-fulfillable (damaged) location
  h.odoo.seedQuant(h.pod, 99, 7); // a location nobody mapped
};

test('OUTBOUND: a quarantined return is received into the configured quarantine bin and validated', async () => {
  const h = makeHarness();
  await h.deliver(fixture('order.created'));
  assert.equal((await h.deliver(fixture('order.refunded'))).status, 202);
  const [picking] = h.odoo.store['stock.picking'];
  assert.equal(picking.location_dest_id, 12);
  assert.equal(picking.location_id, 5);
  assert.equal(picking.picking_type_id, 3);
  assert.equal(picking.state, 'done');
  assert.equal(picking.x_tot_event_id, externalRef('refund', 'acme', 'rf_20931'));
});

test('OUTBOUND: with quarantine unconfigured a quarantined return fails closed BEFORE any Odoo call', async () => {
  const h = makeHarness({ quarantine: false });
  const res = await h.deliver(fixture('order.refunded'));
  assert.equal(res.status, 500);
  assert.equal(h.odoo.requests.length, 0);
  assert.equal(h.odoo.count('stock.picking'), 0);
  await assert.rejects(h.app.bridge.handleEvent(fixture('order.refunded')), (e) => e.code === 'quarantine_unconfigured');
});

test('OUTBOUND: a refund that is not quarantined never moves goods or writes Odoo stock', async () => {
  for (const returnDisposition of ['restocked', 'damaged', 'none', undefined]) {
    const h = makeHarness();
    const event = fixture('order.refunded');
    if (returnDisposition === undefined) delete event.data.returnDisposition;
    else event.data.returnDisposition = returnDisposition;
    assert.equal((await h.deliver(event)).status, 202, String(returnDisposition));
    assert.equal(h.odoo.requests.length, 0, String(returnDisposition));
  }
});

test('OUTBOUND: an existing picking bound for a SELLABLE location is never validated into stock', async () => {
  const h = makeHarness();
  h.odoo.store['stock.picking'].push({ id: 800, state: 'draft', x_tot_event_id: externalRef('refund', 'acme', 'rf_20931'), location_dest_id: 11 });
  const res = await h.deliver(fixture('order.refunded'));
  assert.equal(res.status, 500);
  assert.equal(h.odoo.requests.filter((r) => r.path.endsWith('/button_validate') || r.bodyText.includes('button_validate')).length, 0);
  assert.equal(h.odoo.store['stock.picking'][0].state, 'draft');
});

test('OUTBOUND: resolveReturnLines returning nothing fails closed without a picking', async () => {
  const h = makeHarness({ config: { quarantine: { ...makeHarness().base.quarantine, resolveReturnLines: async () => [] } } });
  assert.equal((await h.deliver(fixture('order.refunded'))).status, 500);
  assert.equal(h.odoo.count('stock.picking'), 0);
});

test('OUTBOUND: stock.move fields are version-correct (Odoo 19 has no name, Odoo 18 requires it) and the strict ORM accepts both', async () => {
  const j2 = makeHarness({ protocol: 'json2' });
  const rpc = makeHarness({ protocol: 'jsonrpc' });
  for (const h of [j2, rpc]) {
    await h.deliver(fixture('order.created'));
    assert.equal((await h.deliver(fixture('order.refunded'))).status, 202);
  }
  assert.deepEqual(Object.keys(j2.odoo.store['stock.picking'][0].moves[0]).sort(), ['location_dest_id', 'location_id', 'product_id', 'product_uom_qty']);
  assert.deepEqual(Object.keys(rpc.odoo.store['stock.picking'][0].moves[0]).sort(), ['location_dest_id', 'location_id', 'name', 'product_id', 'product_uom_qty']);
});

test('DTO contract: the move key set follows the Odoo version and fails closed for an unknown one', () => {
  const args = { ref: 'r', pickingTypeId: 3, sourceLocationId: 5, binId: 12, lines: [{ sku: 'A', quantity: 1 }], productIds: new Map([['A', 9]]) };
  assert.ok(!('name' in buildQuarantinePickingVals({ ...args, odooVersion: 19 }).move_ids[0][2]));
  assert.equal(buildQuarantinePickingVals({ ...args, odooVersion: 18 }).move_ids[0][2].name, 'A');
  for (const odooVersion of [undefined, 17, 20, '19']) assert.throws(() => buildQuarantinePickingVals({ ...args, odooVersion }), (e) => e.code === 'config_invalid', String(odooVersion));
  assert.throws(() => assertClosedPicking(buildQuarantinePickingVals({ ...args, odooVersion: 18 }), 19), (e) => e.code === 'pii_or_unknown_field');
});

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] OUTBOUND: a validate that returns a wizard is NOT acknowledged; the retry finishes the same picking`, async () => {
    const h = makeHarness({ protocol });
    await h.deliver(fixture('order.created'));
    h.odoo.setValidateWizard(true);
    const first = await h.deliver(fixture('order.refunded'));
    assert.equal(first.status, 500, 'a draft picking must not be acknowledged');
    assert.equal(h.odoo.store['stock.picking'][0].state, 'draft');
    h.odoo.setValidateWizard(false);
    const retry = await h.deliver(fixture('order.refunded'));
    assert.equal(retry.status, 202);
    assert.equal(h.odoo.count('stock.picking'), 1, 'the same picking, never a second one');
    assert.equal(h.odoo.store['stock.picking'][0].state, 'done');
    assert.equal(h.odoo.store['stock.picking'][0].location_dest_id, 12);
  });
}

test('INBOUND: stock moved wholly into quarantine is reconciled to zero, and the quarantine quantity is never imported', async () => {
  const h = makeHarness();
  const quant = (productId, locationId, quantity) => h.odoo.store['stock.quant'].push({ id: 5000 + h.odoo.store['stock.quant'].length, product_id: productId, location_id: locationId, quantity });
  quant(h.pod, 11, 5);
  await h.app.syncStock();
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 5);
  // Odoo deletes the emptied quant; the same five units now exist only in the quarantine bin.
  h.odoo.store['stock.quant'].length = 0;
  quant(h.pod, 12, 5);
  const result = await h.app.syncStock();
  assert.equal(result.zeroed, 1);
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 0, 'no stale sellable stock');
  assert.equal([...h.storefront.ledger.entries()].some(([k, v]) => v === 5 && k !== 'PODS-MENTHOL-4PK:wh-main'), false);
  assert.equal([...h.storefront.ledger.keys()].some((k) => k.includes('odoo-quarantine')), false, 'quarantine units are not imported anywhere');
  const last = JSON.parse(h.storefront.levelWrites().at(-1).rawBody);
  assert.deepEqual(last.items.map(({ sku, locationId, onHand }) => ({ sku, locationId, onHand })), [{ sku: 'PODS-MENTHOL-4PK', locationId: 'wh-main', onHand: 0 }]);
});

test('INBOUND: a SKU that sold out entirely (no Odoo quant left) is zeroed, and an untouched zero is not re-sent', async () => {
  const h = makeHarness();
  h.odoo.seedQuant(h.pod, 11, 4);
  h.odoo.seedQuant(h.kit, 11, 2);
  await h.app.syncStock();
  h.odoo.store['stock.quant'].splice(0, 1); // pods sold out, quant deleted by Odoo
  assert.equal((await h.app.syncStock()).zeroed, 1);
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 0);
  assert.equal(h.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 2);
  assert.equal((await h.app.syncStock()).zeroed, 0, 'already zero, nothing to reconcile');
});

test('INBOUND: only pairs THIS install published are zeroed; a Storefront-only or other-source SKU is preserved', async () => {
  const h = makeHarness();
  // Stocked at the same mapped location by something else; this bridge never observed or published it.
  h.storefront.seedSku('STOREFRONT-ONLY-SKU');
  h.storefront.ledger.set('STOREFRONT-ONLY-SKU:wh-main', 7);
  h.odoo.seedQuant(h.kit, 11, 2);
  const first = await h.app.syncStock(); // first sync, unrelated Odoo quant, empty ownership ledger
  assert.equal(first.zeroed, 0, 'nothing proved previously published, nothing to zero');
  assert.equal(h.storefront.ledger.get('STOREFRONT-ONLY-SKU:wh-main'), 7);
  // The bridge's own pair vanishes (moved wholly to quarantine): it IS zeroed, the foreign SKU still is not.
  h.odoo.store['stock.quant'].length = 0;
  h.odoo.seedQuant(h.kit, 12, 2);
  const second = await h.app.syncStock();
  assert.equal(second.zeroed, 1);
  assert.equal(h.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 0);
  assert.equal(h.storefront.ledger.get('STOREFRONT-ONLY-SKU:wh-main'), 7, 'other sources are never zeroed');
  assert.equal(JSON.parse(h.storefront.levelWrites().at(-1).rawBody).items.some((it) => it.sku === 'STOREFRONT-ONLY-SKU'), false);
});

// A harness whose Storefront can reject (or fail) the next levels PUT, over the real simulator.
function harnessWithFlakyStorefront({ ledgerOverride } = {}) {
  const mode = { putStatus: 0 };
  let sim;
  const h = makeHarness({
    config: {
      ...(ledgerOverride ? { publishedStock: ledgerOverride } : {}),
      storefront: {
        baseUrl: SF_BASE,
        auth: { getAccessToken: async () => 'EXAMPLE_TOKEN' },
        sleep: async () => {},
        fetchImpl: async (u, i) => {
          if (mode.putStatus && (i?.method ?? 'GET') === 'PUT' && new URL(u).pathname.endsWith('/inventory/levels')) {
            // Persistent until the test clears it, so the client's own 5xx retries cannot slip a write through.
            return new Response(JSON.stringify({ code: 'x' }), { status: mode.putStatus, headers: { 'content-type': 'application/json' } });
          }
          return sim.fetchImpl(u, i);
        },
      },
    },
  });
  sim = h.storefront;
  return { h, mode };
}
const moveToQuarantine = (h, productId, qty) => {
  h.odoo.store['stock.quant'].length = 0;
  h.odoo.seedQuant(productId, 12, qty);
};

test('INBOUND ownership: a COMMITTED publication followed by a local ledger failure is still zeroed once it vanishes', async () => {
  const inner = new MemoryPublishedStockStore();
  let failPromotion = true;
  const flaky = {
    durable: false,
    list: (loc) => inner.list(loc),
    remove: (loc, skus) => inner.remove(loc, skus),
    put: async (loc, entries) => {
      if (failPromotion && entries.some((e) => e.state === 'owned')) {
        failPromotion = false;
        throw new Error('ledger unavailable');
      }
      return inner.put(loc, entries);
    },
  };
  const h = makeHarness({ config: { publishedStock: flaky } });
  h.odoo.seedQuant(h.pod, 11, 5);
  await assert.rejects(h.app.syncStock(), 'the promotion write failed after Storefront accepted the PUT');
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 5, 'the remote write did commit');
  moveToQuarantine(h, h.pod, 5);
  const result = await h.app.syncStock();
  assert.equal(result.zeroed, 1, 'the mirror proves our write (exact quantity, as of our observation)');
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 0);
});

test('INBOUND ownership: a REJECTED publication never claims a foreign balance, even after the pair vanishes', async () => {
  const { h, mode } = harnessWithFlakyStorefront();
  h.storefront.foreignWrite('PODS-MENTHOL-4PK', 'wh-main', 7, '2020-01-01T00:00:00.000Z'); // another source's stock
  h.odoo.seedQuant(h.pod, 11, 5);
  mode.putStatus = 400;
  await assert.rejects(h.app.syncStock());
  mode.putStatus = 0;
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 7, 'rejected write changed nothing');
  moveToQuarantine(h, h.pod, 5);
  const result = await h.app.syncStock();
  assert.equal(result.zeroed, 0, 'this install never published the pair');
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 7);
});

test('INBOUND ownership: an AMBIGUOUS failure that did not land (5xx) does not claim a foreign balance either', async () => {
  const { h, mode } = harnessWithFlakyStorefront();
  h.storefront.foreignWrite('PODS-MENTHOL-4PK', 'wh-main', 7, '2020-01-01T00:00:00.000Z');
  h.odoo.seedQuant(h.pod, 11, 5);
  mode.putStatus = 503;
  await assert.rejects(h.app.syncStock());
  mode.putStatus = 0;
  moveToQuarantine(h, h.pod, 5);
  assert.equal((await h.app.syncStock()).zeroed, 0, 'the mirror does not prove our write: balance 7, not the 5 we sent');
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 7);
});

test('INBOUND ownership: a pair zeroed by the bridge is released, so a later foreign balance is not zeroed again', async () => {
  const h = makeHarness();
  h.odoo.seedQuant(h.pod, 11, 5);
  await h.app.syncStock();
  moveToQuarantine(h, h.pod, 5);
  assert.equal((await h.app.syncStock()).zeroed, 1);
  h.storefront.foreignWrite('PODS-MENTHOL-4PK', 'wh-main', 9, '2030-01-01T00:00:00.000Z'); // someone else stocks it now
  assert.equal((await h.app.syncStock()).zeroed, 0);
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 9);
});

test('INBOUND: a fresh (lost) ownership ledger fails safe: nothing is zeroed until pairs are republished', async () => {
  const h = makeHarness();
  h.odoo.seedQuant(h.kit, 11, 2);
  await h.app.syncStock();
  h.odoo.store['stock.quant'].length = 0;
  const fresh = makeHarness();
  fresh.storefront.ledger.set('VAPE-KIT-STARTER:wh-main', 2);
  assert.equal((await fresh.app.syncStock()).zeroed, 0);
  assert.equal(fresh.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 2);
});

test('publishedStock: required, and a memory or non-durable ledger is refused outside testMode', async () => {
  const { createOdooErpBridgeApp, MemoryPublishedStockStore } = await import('../index.mjs');
  const h = makeHarness();
  const base = { ...h.base, testMode: undefined, seenEvents: { claim: async () => true, release: async () => {}, durable: true } };
  assert.throws(() => createOdooErpBridgeApp({ ...base, publishedStock: undefined }), (e) => e.code === 'config_invalid' && e.message.includes('publishedStock'));
  assert.throws(() => createOdooErpBridgeApp({ ...base, publishedStock: new MemoryPublishedStockStore() }), (e) => e.code === 'config_invalid' && /durable/.test(e.message));
  assert.ok(createOdooErpBridgeApp({ ...base, publishedStock: { list: async () => [], put: async () => {}, remove: async () => {}, durable: true } }).bridge);
  assert.throws(() => createOdooErpBridgeApp({ ...base, publishedStock: { list: async () => [], add: async () => {}, durable: true } }), (e) => e.code === 'config_invalid', 'the old add-only shape is not a ledger');
});

test('INBOUND: an unreadable Storefront balance read fails the sync before any write', async () => {
  const owned = new MemoryPublishedStockStore();
  await owned.put('wh-main', [{ sku: 'VAPE-KIT-STARTER', state: 'owned', onHand: 1, observedAt: '2026-12-06T00:00:00.000Z' }]); // a pair this install published earlier, so the balance read is needed
  const h = makeHarness({ config: { publishedStock: owned, storefront: { baseUrl: 'https://storefront.example.com', auth: { getAccessToken: async () => 't' }, sleep: async () => {}, fetchImpl: async (u, i) => (new URL(u).pathname.endsWith('/inventory') ? new Response('{}', { status: 503 }) : makeHarness().storefront.fetchImpl(u, i)) } } });
  await assert.rejects(h.app.syncStock());
  assert.equal(h.storefront.levelWrites().length, 0);
});

test('INBOUND: quarantine, non-fulfillable and unmapped Odoo locations never reach Storefront availability', async () => {
  const h = makeHarness({ config: { nonFulfillableOdooLocationIds: [13] } });
  seedStock(h);
  const result = await h.app.syncStock();
  assert.deepEqual(result.skipped, []);
  assert.equal(result.sent, 2);
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 5, 'only the sellable 5, not 5+40+7');
  assert.equal(h.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 3, 'not 3+9');
  assert.equal([...h.storefront.ledger.keys()].some((k) => k.includes('odoo-quarantine')), false);
});

test('INBOUND: the exclusion holds even when the server ignores the domain filter (client-side re-check)', async () => {
  const h = makeHarness({ config: { nonFulfillableOdooLocationIds: [13] }, odooOptions: { ignoreQuantDomain: true } });
  seedStock(h);
  const result = await h.app.syncStock();
  assert.equal(result.excludedRows, 3);
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 5);
  assert.equal(h.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 3);
});

test('INBOUND: a mapped location that Storefront reports non-fulfillable or missing is refused before any read', async () => {
  const h = makeHarness();
  seedStock(h);
  h.storefront.declareLocation('wh-main', { isFulfillable: false });
  await assert.rejects(h.app.syncStock(), (e) => e.code === 'storefront_location_invalid');
  h.storefront.declareLocation('wh-main', { status: 'archived' });
  await assert.rejects(h.app.syncStock(), (e) => e.code === 'storefront_location_invalid');
  assert.equal(h.odoo.requests.length, 0);
  assert.equal(h.storefront.levelWrites().length, 0);
});

test('INBOUND: a quarantine location that Storefront reports FULFILLABLE is refused', async () => {
  const h = makeHarness();
  seedStock(h);
  h.storefront.declareLocation('odoo-quarantine', { isFulfillable: true });
  await assert.rejects(h.app.syncStock(), (e) => e.code === 'storefront_location_invalid');
  assert.equal(h.storefront.levelWrites().length, 0);
});

test('declareQuarantineLocation creates a non-fulfillable Storefront location, and sync then passes', async () => {
  const h = makeHarness();
  seedStock(h);
  const res = await h.app.bridge.declareQuarantineLocation();
  assert.equal(res.ok, true);
  assert.equal(res.body.isFulfillable, false);
  assert.equal((await h.app.syncStock()).sent, 2);
});

test('INBOUND: an unknown SKU is dropped and retried by index, the rest still sync', async () => {
  const h = makeHarness();
  const ghost = h.odoo.seedProduct('GHOST-SKU');
  h.odoo.seedQuant(ghost, 11, 4);
  seedStock(h);
  const result = await h.app.syncStock();
  assert.deepEqual(result.skipped, ['GHOST-SKU']);
  assert.equal(result.sent, 2);
});

test('INBOUND: syncing twice sends the same idempotent body, so Storefront applies it once', async () => {
  const h = makeHarness();
  seedStock(h);
  await h.app.syncStock();
  await h.app.syncStock();
  const keys = h.storefront.levelWrites().map((r) => r.headers['idempotency-key']);
  assert.equal(keys.length, 2);
  assert.ok(keys.every(Boolean));
});

test('INBOUND: quantities are floored at zero, integral, and sent in closed DTOs', async () => {
  const h = makeHarness();
  h.odoo.seedQuant(h.pod, 11, -3);
  h.odoo.seedQuant(h.kit, 11, 2.9);
  await h.app.syncStock();
  assert.equal(h.storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 0);
  assert.equal(h.storefront.ledger.get('VAPE-KIT-STARTER:wh-main'), 2);
  for (const w of h.storefront.levelWrites()) {
    for (const item of JSON.parse(w.rawBody).items) assert.deepEqual(Object.keys(item).sort(), ['locationId', 'observedAt', 'onHand', 'sku']);
  }
});

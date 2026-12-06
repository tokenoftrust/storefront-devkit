import assert from 'node:assert/strict';
import test from 'node:test';
import { externalRef } from '../src/dto.mjs';
import { fixture, makeHarness } from './support/harness.mjs';

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] sale.order create commits but the reply is lost, then the retry creates no duplicate order`, async () => {
    const h = makeHarness({ protocol });
    h.odoo.failNext('sale.order', 'create', 'after-commit');
    const first = await h.deliver(fixture('order.created'));
    assert.equal(first.status, 500, 'the sender is told to retry');
    assert.equal(h.odoo.count('sale.order'), 1, 'the write did land');
    const retry = await h.deliver(fixture('order.created')); // claim was released by the receiver
    assert.equal(retry.status, 202);
    assert.equal(h.odoo.count('sale.order'), 1, 'the retry finds the order by reference');
  });

  test(`[${protocol}] picking created but validation fails, then the retry validates the SAME picking`, async () => {
    const h = makeHarness({ protocol });
    assert.equal((await h.deliver(fixture('order.created'))).status, 202);
    h.odoo.failNext('stock.picking', 'button_validate', 'before-commit');
    const first = await h.deliver(fixture('order.refunded'));
    assert.equal(first.status, 500);
    assert.equal(h.odoo.count('stock.picking'), 1);
    assert.equal(h.odoo.store['stock.picking'][0].state, 'draft');
    const retry = await h.deliver(fixture('order.refunded'));
    assert.equal(retry.status, 202);
    assert.equal(h.odoo.count('stock.picking'), 1, 'zero duplicate stock moves');
    assert.equal(h.odoo.store['stock.picking'][0].moves.length, 1);
    assert.equal(h.odoo.store['stock.picking'][0].state, 'done');
  });
}

test('a redelivery under a NEW event id (the replay store forgot it) still creates nothing twice', async () => {
  const h = makeHarness();
  assert.equal((await h.deliver(fixture('order.created'))).status, 202);
  const again = await h.deliver({ ...fixture('order.created'), id: 'evt_odoo_order_created_02' });
  assert.equal(again.status, 202);
  assert.equal(h.odoo.count('sale.order'), 1);
  await h.deliver(fixture('order.refunded'));
  await h.deliver({ ...fixture('order.refunded'), id: 'evt_odoo_order_refunded_02' });
  assert.equal(h.odoo.count('stock.picking'), 1);
});

test('a unique-key violation from a concurrent writer resolves to the winner instead of failing', async () => {
  const h = makeHarness();
  // Another worker commits between our search and our create.
  const realFetch = h.odoo.fetchImpl;
  let injected = false;
  h.base.dns.fetchPinned = async (url, init) => {
    const body = JSON.parse(init.body);
    if (!injected && url.endsWith('/sale.order/create')) {
      injected = true;
      h.odoo.store['sale.order'].push({ id: 900, state: 'draft', client_order_ref: body.vals_list[0].client_order_ref });
    }
    return realFetch(url, init);
  };
  const { createOdooErpBridgeApp } = await import('../index.mjs');
  const app = createOdooErpBridgeApp(h.base);
  const result = await app.bridge.handleEvent(fixture('order.created'));
  assert.deepEqual(result, { action: 'exists', odooOrderId: 900 });
  assert.equal(h.odoo.count('sale.order'), 1);
});

test('the reference is deterministic, tenant-scoped and independent of the event id', async () => {
  const h = makeHarness();
  await h.deliver(fixture('order.created'));
  assert.equal(h.odoo.store['sale.order'][0].client_order_ref, externalRef('order', 'acme', 'ord_10482'));
  assert.notEqual(externalRef('order', 'acme', 'ord_1'), externalRef('order', 'other', 'ord_1'));
  assert.equal(h.odoo.store['sale.order'][0].x_tot_event_id, 'evt_odoo_order_created_01');
});

test('fulfillment status is monotonic and idempotent; a late partial never rolls back fulfilled', async () => {
  const h = makeHarness();
  await h.deliver(fixture('order.created'));
  await h.deliver(fixture('order.partially_fulfilled'));
  assert.equal(h.odoo.store['sale.order'][0].x_tot_fulfillment_status, 'partial');
  await h.deliver(fixture('order.fulfilled'));
  assert.equal(h.odoo.store['sale.order'][0].x_tot_fulfillment_status, 'fulfilled');
  const writes = () => h.odoo.requests.filter((r) => r.path.endsWith('/write')).length;
  const before = writes();
  await h.deliver({ ...fixture('order.partially_fulfilled'), id: 'evt_late_partial' });
  assert.equal(h.odoo.store['sale.order'][0].x_tot_fulfillment_status, 'fulfilled');
  assert.equal(writes(), before, 'no Odoo write for an out-of-order partial');
});

test('a fulfillment event before the order is mirrored fails (so the sender redelivers) and writes nothing', async () => {
  const h = makeHarness();
  const res = await h.deliver(fixture('order.fulfilled'));
  assert.equal(res.status, 500);
  assert.equal(h.odoo.requests.filter((r) => /\/(?:create|write)$/.test(r.path)).length, 0);
});

test('order.cancelled cancels once and is idempotent', async () => {
  const h = makeHarness();
  await h.deliver(fixture('order.created'));
  assert.equal((await h.deliver(fixture('order.cancelled'))).status, 202);
  assert.equal(h.odoo.store['sale.order'][0].state, 'cancel');
  const before = h.odoo.requests.length;
  await h.deliver({ ...fixture('order.cancelled'), id: 'evt_cancel_2' });
  const calls = h.odoo.requests.slice(before).filter((r) => r.path.endsWith('/action_cancel'));
  assert.equal(calls.length, 0);
});

test('unknown SKUs fail closed without creating anything', async () => {
  const h = makeHarness();
  const event = fixture('order.created');
  event.data.lineItems.push({ sku: 'NOT-IN-ODOO', quantity: 1, lineTotal: 1 });
  const res = await h.deliver(event);
  assert.equal(res.status, 500);
  assert.equal(h.odoo.count('sale.order'), 0);
});

test('an order event without lines is hydrated through orders:read-minimal', async () => {
  const h = makeHarness();
  h.storefront.seedOrder({ id: 'ord_10482', status: 'created', currency: 'USD', lineItems: [{ sku: 'PODS-MENTHOL-4PK', quantity: 2, lineTotal: 70 }] });
  const event = fixture('order.created');
  delete event.data.lineItems;
  assert.equal((await h.deliver(event)).status, 202);
  assert.equal(h.storefront.requests.filter((r) => r.path === '/orders/ord_10482').length, 1);
  assert.equal(h.odoo.store['sale.order'][0].lines[0].product_uom_qty, 2);
  assert.equal(h.odoo.store['sale.order'][0].lines[0].price_unit, 35);
});

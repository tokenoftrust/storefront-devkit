import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTRACT_ORDER_FIXTURES,
  contractOrder,
  contractOrderLineItem,
  createFakeStorefront,
  fulfillmentAssignment,
} from '../src/order-fixtures.js';

test('contractOrderLineItem matches orderMapper wire shape and refuses lineId fail-closed', () => {
  const line = contractOrderLineItem({ sku: 'SKU-X', quantity: 3, unitPrice: 12.5 });
  assert.deepEqual(line, { sku: 'SKU-X', quantity: 3, unitPrice: 12.5, lineTotal: 37.5 });
  assert.equal(Object.hasOwn(line, 'lineId'), false);

  assert.throws(
    () => contractOrderLineItem({ sku: 'SKU-X', quantity: 1, lineId: 'l1' }),
    /do not carry lineId/i,
  );
  assert.throws(
    () => contractOrder({ lineItems: [{ sku: 'SKU-X', quantity: 1, lineId: 'l1' }] }),
    /do not carry lineId/i,
  );
});

test('CONTRACT_ORDER_FIXTURES provide realistic USD totals, discounts, duplicate SKUs, remainders, and non-USD without lineId', () => {
  const std = CONTRACT_ORDER_FIXTURES.standard();
  assert.equal(std.currency, 'USD');
  assert.equal(std.total, 59.22);
  assert.equal(std.shippingLabel, 'Standard Ground');
  assert.ok(std.lineItems.every((l) => !Object.hasOwn(l, 'lineId')));

  const disc = CONTRACT_ORDER_FIXTURES.discounted();
  assert.equal(disc.subtotal, 50);
  assert.equal(disc.shipping, 5);
  assert.equal(disc.tax, 4);
  assert.equal(disc.total, 49);

  const dup = CONTRACT_ORDER_FIXTURES.duplicateSkuMultiPrice();
  assert.equal(dup.lineItems.filter((l) => l.sku === 'SKU-A').length, 2);
  assert.deepEqual(dup.lineItems.filter((l) => l.sku === 'SKU-A').map((l) => l.unitPrice), [30, 10]);
  assert.ok(dup.lineItems.every((l) => !Object.hasOwn(l, 'lineId')));

  const rem = CONTRACT_ORDER_FIXTURES.roundingRemainder();
  assert.equal(rem.lineItems[0].quantity, 3);
  assert.equal(rem.lineItems[0].lineTotal, 10);
  assert.equal(rem.lineItems[0].unitPrice, undefined);

  const eur = CONTRACT_ORDER_FIXTURES.nonUsd();
  assert.equal(eur.currency, 'EUR');
});

test('createFakeStorefront serves contract-shaped orders (no lineId) and supports assignments, retries, and idempotency', async () => {
  const asg = fulfillmentAssignment({
    orderId: 'ord_live_1',
    lines: [{ lineId: 'l1', sku: 'SKU-A', locationId: 'loc-1', quantity: 2, shipped: 0, cancelled: 0, remaining: 2 }],
  });
  const sf = createFakeStorefront({
    assignments: [asg],
    failNext: { '/orders/ord_live_1': 1 },
  });

  const failed = await sf.call('GET', '/orders/ord_live_1');
  assert.equal(failed.ok, false);
  assert.equal(failed.status, 503);

  const orderRes = await sf.call('GET', '/orders/ord_live_1');
  assert.equal(orderRes.ok, true);
  assert.equal(orderRes.body.id, 'ord_live_1');
  assert.equal(orderRes.body.currency, 'USD');
  assert.deepEqual(orderRes.body.lineItems, [{ sku: 'SKU-A', quantity: 2 }]);
  assert.equal(Object.hasOwn(orderRes.body.lineItems[0], 'lineId'), false);

  const carriers = await sf.call('GET', '/fulfillment/carriers');
  assert.equal(carriers.ok, true);
  assert.deepEqual(carriers.body.allowedCarriers, ['UPS', 'FEDEX']);

  const first = await sf.call('POST', '/fulfillment/assignments/asg_1/shipments', {
    body: { carrier: 'UPS', trackingNumber: '1Z999AA10123456784', lines: [{ sku: 'SKU-A', quantity: 2 }] },
    idempotencyKey: 'idem-1',
  });
  const replay = await sf.call('POST', '/fulfillment/assignments/asg_1/shipments', {
    body: { carrier: 'UPS', trackingNumber: '1Z999AA10123456784', lines: [{ sku: 'SKU-A', quantity: 2 }] },
    idempotencyKey: 'idem-1',
  });
  assert.equal(first.ok, true);
  assert.deepEqual(replay, first);
  assert.equal(sf.count('shipments'), 1);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './support/demo.mjs';
const posts = h => h.calls.filter(c => c.method === 'POST');
test('commission uses merchandise only and writes the documented app-owned record', async () => {
  const h = await harness(); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.deepEqual(posts(h)[0].body, { clickId: h.fixture.context.click.clickId, amountMinor: 1000, currency: 'USD' });
  assert.equal(posts(h)[1].body.commission.amount, 10); assert.equal(posts(h)[1].body.orderId, h.fixture.context.orderId);
  assert.match(posts(h)[1].url, /\/api\/apps\/v1\/attribution$/);
  assert.ok(!('customerHash' in posts(h)[1].body));
});
test('unpaid, unattributed, inconsistent, unsupported currency and unsafe amounts produce no postback', async () => {
  for (const change of [f => f.context.status = 'refunded', f => f.context.click = null, f => f.context.commissionableSubtotalMinor++, f => f.context.currency = 'JPY', f => f.context.commissionableSubtotalMinor = Number.MAX_SAFE_INTEGER + 1]) {
    const h = await harness({ change }); await h.connector.receive(h.delivery); assert.equal(posts(h).length, 0);
  }
});
test('postback redirect cannot cause platform attribution writeback', async () => {
  const h = await harness({ transport: async u => u.hostname === 'sink.example.com' ? new Response(null, { status: 302, headers: { location: 'https://another.example.com' } }) : undefined });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(posts(h).length, 1);
});
test('writeback redelivery reuses the partner conversion key', async () => {
  const h = await harness({ failWritebackOnce: true });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.equal(posts(h)[0].headers['idempotency-key'], posts(h)[2].headers['idempotency-key']);
  assert.deepEqual(posts(h)[1].body, posts(h)[3].body);
});

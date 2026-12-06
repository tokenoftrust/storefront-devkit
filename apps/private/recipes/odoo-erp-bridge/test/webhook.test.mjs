import assert from 'node:assert/strict';
import test from 'node:test';
import { MemorySeenEventStore } from '../vendor/connector-kit/index.js';
import { createOdooErpBridgeApp } from '../index.mjs';
import { ENDPOINT, INSTALL, fixture, makeHarness } from './support/harness.mjs';

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] a validly signed event is applied and acknowledged`, async () => {
    const h = makeHarness({ protocol });
    const res = await h.deliver(fixture('order.created'));
    assert.equal(res.status, 202);
    assert.equal(h.odoo.count('sale.order'), 1);
  });
}

test('RFC 9421: tampered body, missing signature and unknown key are refused before any Odoo call', async () => {
  const h = makeHarness();
  const tampered = await h.deliver(fixture('order.created'), { tamperBody: true });
  assert.equal(tampered.status, 400);
  const unsigned = await h.app.handleWebhook(new Request(ENDPOINT, { method: 'POST', body: JSON.stringify(fixture('order.created')) }));
  assert.equal(unsigned.status, 400);
  const other = makeHarness();
  const foreign = await h.app.handleWebhook(other.signer.signDelivery(fixture('order.created'), { endpoint: ENDPOINT }));
  assert.equal(foreign.status, 401);
  const stale = await h.deliver(fixture('order.created'), { created: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal(stale.status, 401);
  assert.equal(h.odoo.requests.length, 0);
  assert.equal(h.odoo.count('sale.order'), 0);
});

test('a validly signed event for ANOTHER TENANT returns 403 before any Odoo call', async () => {
  const h = makeHarness();
  const event = { ...fixture('order.created'), id: 'evt_x_tenant', tenantid: 'other', source: '/tenants/other/storefront' };
  const res = await h.deliver(event);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { accepted: false, code: 'tenant_mismatch' });
  assert.equal(h.odoo.requests.length, 0);
});

test('a validly signed event for ANOTHER INSTALL returns 403 before any Odoo call', async () => {
  const h = makeHarness();
  const res = await h.deliver({ ...fixture('order.created'), id: 'evt_x_install', appinstallid: 'inst_01JZZZZZZZZZZZZZZZZZZZZZZZ' });
  assert.equal(res.status, 403);
  assert.equal(h.odoo.requests.length, 0);
  assert.equal(h.odoo.count('sale.order'), 0);
});

test('a source that disagrees with tenantid is refused (shared-key confusion)', async () => {
  const h = makeHarness();
  const res = await h.deliver({ ...fixture('order.created'), id: 'evt_src', source: '/tenants/other/storefront' });
  assert.equal(res.status, 403);
  assert.equal(h.odoo.requests.length, 0);
});

test('startup refuses a missing, empty or non-string tenant or appInstallId', () => {
  const h = makeHarness();
  for (const [key, value] of [['tenant', undefined], ['tenant', ''], ['tenant', '   '], ['tenant', 7], ['appInstallId', undefined], ['appInstallId', ''], ['appInstallId', null]]) {
    assert.throws(() => createOdooErpBridgeApp({ ...h.base, [key]: value }), (e) => e.code === 'config_invalid' && e.message.includes(key), `${key}=${String(value)}`);
  }
});

test('handlers called directly are bound to the same tenant and install (defence in depth)', async () => {
  const h = makeHarness();
  for (const patch of [{ tenantid: 'other' }, { appinstallid: 'inst_other' }]) {
    await assert.rejects(h.app.bridge.handleEvent({ ...fixture('order.created'), ...patch }), (e) => e.code === 'tenant_mismatch');
  }
  assert.equal(h.odoo.requests.length, 0);
});

test('a replayed event id is acknowledged without a second Odoo write', async () => {
  const h = makeHarness();
  assert.equal((await h.deliver(fixture('order.created'))).status, 202);
  const before = h.odoo.requests.length;
  assert.equal((await h.deliver(fixture('order.created'))).status, 200);
  assert.equal(h.odoo.requests.length, before);
});

test('unrelated event types are acknowledged and ignored', async () => {
  const h = makeHarness();
  const res = await h.deliver({ ...fixture('order.created'), id: 'evt_paid', type: 'com.tokenoftrust.storefront.order.paid' });
  assert.equal(res.status, 202);
  assert.equal(h.odoo.requests.length, 0);
});

test('seenEvents: MemorySeenEventStore and non-durable stores are refused outside testMode', () => {
  const h = makeHarness();
  const base = { ...h.base, testMode: undefined, publishedStock: { list: async () => [], put: async () => {}, remove: async () => {}, durable: true } };
  assert.throws(() => createOdooErpBridgeApp({ ...base, seenEvents: new MemorySeenEventStore() }), (e) => e.code === 'config_invalid' && /durable/.test(e.message));
  const unmarked = { claim: async () => true, release: async () => {} };
  assert.throws(() => createOdooErpBridgeApp({ ...base, seenEvents: unmarked }), (e) => e.code === 'config_invalid');
  assert.throws(() => createOdooErpBridgeApp({ ...base, seenEvents: undefined }), (e) => e.code === 'config_invalid');
  const app = createOdooErpBridgeApp({ ...base, seenEvents: { ...unmarked, durable: true } });
  assert.ok(app.bridge);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createOdooErpBridgeApp } from '../index.mjs';
import { CREDENTIALS, fixture, makeHarness } from './support/harness.mjs';

const paths = (h) => [...new Set(h.odoo.requests.map((r) => (r.path.startsWith('/json/2/') ? '/json/2' : r.path)))];

test('json2 pinned: every call goes to /json/2/<model>/<method> and never /jsonrpc', async () => {
  const h = makeHarness({ protocol: 'json2' });
  assert.equal((await h.deliver(fixture('order.created'))).status, 202);
  assert.deepEqual(paths(h), ['/json/2']);
  assert.ok(h.odoo.requests.every((r) => r.headers.authorization.toLowerCase() === `bearer ${CREDENTIALS.json2.apiKey}`.toLowerCase()));
});

test('jsonrpc pinned: every call goes to /jsonrpc and never /json/2', async () => {
  const h = makeHarness({ protocol: 'jsonrpc' });
  assert.equal((await h.deliver(fixture('order.created'))).status, 202);
  assert.deepEqual(paths(h), ['/jsonrpc']);
  const body = JSON.parse(h.odoo.requests[0].bodyText);
  assert.equal(body.params.service, 'object');
  assert.equal(body.params.method, 'execute_kw');
});

test('no downgrade: a json2 failure (404 on an Odoo 18 host) never falls back to /jsonrpc', async () => {
  const odoo18 = makeHarness({ protocol: 'jsonrpc' }); // an Odoo 18 server answers 404 on /json/2
  const h = makeHarness({ protocol: 'json2', config: { dns: { resolve: async () => ['93.184.216.34'], fetchPinned: (u, i) => odoo18.odoo.fetchImpl(u, i) } } });
  const res = await h.deliver(fixture('order.created'));
  assert.equal(res.status, 500);
  assert.ok(odoo18.odoo.requests.length > 0);
  assert.ok(odoo18.odoo.requests.every((r) => r.path.startsWith('/json/2/')), 'only json2 paths were ever tried');
  assert.equal(odoo18.odoo.count('sale.order'), 0);
});

test('no upgrade either: a jsonrpc pin against an Odoo 19 host never tries /json/2', async () => {
  const odoo19 = makeHarness({ protocol: 'json2' });
  const h = makeHarness({ protocol: 'jsonrpc', config: { dns: { resolve: async () => ['93.184.216.34'], fetchPinned: (u, i) => odoo19.odoo.fetchImpl(u, i) } } });
  assert.equal((await h.deliver(fixture('order.created'))).status, 500);
  assert.ok(odoo19.odoo.requests.every((r) => r.path === '/jsonrpc'));
});

test('an unpinned, unknown or auto protocol is refused at startup', () => {
  const h = makeHarness();
  for (const odooProtocol of [undefined, '', 'auto', 'json-2', 'JSON2', 'xmlrpc', 2]) {
    assert.throws(() => createOdooErpBridgeApp({ ...h.base, odooProtocol }), (e) => e.code === 'config_invalid' && e.message.includes('odooProtocol'), String(odooProtocol));
  }
});

test('credential shape must match the pinned protocol', () => {
  const h = makeHarness();
  assert.throws(() => createOdooErpBridgeApp({ ...h.base, odooProtocol: 'jsonrpc', odooCredentials: { apiKey: 'x'.repeat(12) } }), (e) => e.code === 'config_invalid');
  assert.throws(() => createOdooErpBridgeApp({ ...h.base, odooCredentials: {} }), (e) => e.code === 'config_invalid');
  assert.throws(() => createOdooErpBridgeApp({ ...h.base, odooProtocol: 'jsonrpc', odooCredentials: { db: 'd', uid: -1, password: 'pw' } }), (e) => e.code === 'config_invalid');
});

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] wrong credentials are refused by Odoo, nothing is written, and the secret is not in the failure`, async () => {
    const bad = protocol === 'json2' ? { apiKey: 'WRONG_KEY_zzzzzz' } : { db: 'example_db', uid: 7431, password: 'WRONG_PASSWORD_zzzz' };
    const h = makeHarness({ protocol, config: { odooCredentials: bad } });
    const res = await h.deliver(fixture('order.created'));
    assert.equal(res.status, 500);
    assert.equal(h.odoo.count('sale.order'), 0);
    assert.ok(!JSON.stringify(await res.text()).includes('WRONG_'));
  });
}

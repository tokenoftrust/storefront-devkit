import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './support/demo.mjs';
import { pinnedFetch, publicAddress } from '../runtime.mjs';

const effects = h => h.calls.filter(call => call.method === 'POST');
test('signed synthetic event produces the intended effect once; replay has no effect', async () => {
  const h = await harness(); assert.equal((await h.connector.receive(h.delivery)).status, 202);
  assert.ok(effects(h).length > 0); const count = h.calls.length;
  assert.deepEqual(await h.connector.receive(h.delivery), { status: 200, body: { accepted: true, duplicate: true } });
  assert.equal(h.calls.length, count);
  for (const call of effects(h)) assert.match(call.headers['idempotency-key'], /^[!-~]{8,128}$/);
});
test('changed raw bytes fail the digest before any external action', async () => {
  const h = await harness(); const result = await h.connector.receive({ ...h.delivery, body: h.delivery.body + ' ' });
  assert.equal(result.body.code, 'digest_mismatch'); assert.equal(h.calls.length, 0);
});
test('missing signature fails closed even with a correct digest', async () => {
  const h = await harness(); delete h.delivery.headers.signature;
  assert.equal((await h.connector.receive(h.delivery)).body.code, 'signature_missing'); assert.equal(h.calls.length, 0);
});
test('forged signature and wrong signed destination have no effect', async () => {
  const h = await harness(); h.delivery.headers.signature = 'sig1=:' + Buffer.alloc(256).toString('base64') + ':';
  assert.equal((await h.connector.receive(h.delivery)).body.code, 'signature_invalid');
  assert.equal((await h.connector.receive(await h.signed(h.event, { target: 'https://other.example.com/webhook' }))).body.code, 'signature_invalid');
  assert.equal(h.calls.length, 0);
});
test('stale and future signatures have no effect', async () => {
  const h = await harness();
  for (const age of [301, -61]) assert.equal((await h.connector.receive(await h.signed(h.event, { age }))).body.code, 'signature_expired');
  assert.equal(h.calls.length, 0);
});
test('wrong installation is refused without a network request', async () => {
  const h = await harness(); h.event.appinstallid = 'another_install';
  assert.equal((await h.connector.receive(await h.signed())).body.code, 'tenant_mismatch'); assert.equal(h.calls.length, 0);
});
test('private or mixed DNS results fail before transport', async () => {
  for (const addresses of [['127.0.0.1'], ['93.184.216.34','10.0.0.1'], ['169.254.169.254'], ['::1']]) {
    const h = await harness({ resolve: async () => addresses.map(address => ({ address })) });
    assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(h.calls.length, 0);
  }
});
test('HTTP, private hostnames, and non-pinned destinations are rejected', async () => {
  let sent = false;
  const fetch = pinnedFetch({ origins: ['https://sink.example.com'], resolve: async () => [{ address: '93.184.216.34' }], transport: async () => { sent = true; return new Response(); } });
  for (const url of ['http://sink.example.com','https://localhost','https://' + '127.0.0.1','https://another.example.com','https://' + 'sink.example.com' + '@localhost','https://sink.example.com:8443']) await assert.rejects(fetch(url));
  assert.equal(sent, false);
  for (const address of ['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','172.16.0.1','192.168.1.1','198.18.0.1','224.0.0.1','::ffff:127.0.0.1']) assert.equal(publicAddress(address), false);
});
test('redirects are rejected without following Location', async () => {
  const h = await harness({ transport: async () => new Response(null, { status: 302, headers: { location: 'http://' + '127.0.0.1' } }) });
  assert.equal((await h.connector.receive(h.delivery)).status, 500); assert.equal(h.calls.length, 1);
});
test('handler error response never includes remote payloads or credentials', async () => {
  const h = await harness({ transport: async () => { throw new Error('sensitive-test-marker'); } });
  const result = await h.connector.receive(h.delivery);
  assert.deepEqual(result, { status: 500, body: { accepted: false, code: 'handler_failed' } });
});
test('service factory requires an explicit replay adapter', async () => {
  await assert.rejects(harness({ config: { seenEvents: undefined } }));
});

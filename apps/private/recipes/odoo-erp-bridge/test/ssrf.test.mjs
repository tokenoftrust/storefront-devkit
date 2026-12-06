import assert from 'node:assert/strict';
import test from 'node:test';
import { BridgeError } from '../src/errors.mjs';
import { assertPublicAddress, assertSafeOdooBaseUrl, isPrivateAddress, resolvePinned } from '../src/ssrf.mjs';
import { makeHarness } from './support/harness.mjs';
import { fixture } from './support/harness.mjs';

const refused = (url, opts) => assert.throws(() => assertSafeOdooBaseUrl(url, opts), (e) => e instanceof BridgeError && e.code === 'ssrf_blocked', url);

test('accepts a plain public https origin and normalises it', () => {
  assert.equal(assertSafeOdooBaseUrl('https://odoo.example.com/'), 'https://odoo.example.com');
  assert.equal(assertSafeOdooBaseUrl('https://odoo.example.com/prefix/'), 'https://odoo.example.com/prefix');
  assert.equal(assertSafeOdooBaseUrl('https://93.184.216.34'), 'https://93.184.216.34');
  assert.equal(assertSafeOdooBaseUrl('https://[2606:2800:220:1:248:1893:25c8:1946]'), 'https://[2606:2800:220:1:248:1893:25c8:1946]');
});

test('refuses non-https, credentials, query, fragment and unlisted ports', () => {
  for (const url of ['http://odoo.example.com', 'ftp://odoo.example.com', 'odoo.example.com', '', 'https://user:pw@odoo.example.com', 'https://odoo.example.com?x=1', 'https://odoo.example.com/#f', 'https://odoo.example.com:8069', 'https://odoo.example.com\\@evil.example.net']) refused(url);
  assert.equal(assertSafeOdooBaseUrl('https://odoo.example.com:8443', { allowedPorts: [443, 8443] }), 'https://odoo.example.com:8443');
});

test('refuses private, loopback, link-local, CGNAT and metadata IPv4 literals', () => {
  for (const host of ['127.0.0.1', '127.255.255.254', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '198.18.0.1', '224.0.0.1', '255.255.255.255', '192.0.2.1']) refused(`https://${host}`);
  assert.equal(assertSafeOdooBaseUrl('https://172.15.0.1'), 'https://172.15.0.1');
  assert.equal(assertSafeOdooBaseUrl('https://172.32.0.1'), 'https://172.32.0.1');
});

test('refuses decimal, octal, hex and short IPv4 encodings instead of normalising them', () => {
  for (const host of ['2130706433', '0177.0.0.1', '0x7f.0.0.1', '0x7f000001', '127.1', '017700000001', '2852039166', '0251.0376.0251.0376', '1.1.1', '08.8.8.8']) refused(`https://${host}`);
});

test('refuses private IPv6 literals, including mapped IPv4, NAT64 and 6to4 embeddings', () => {
  for (const host of ['[::1]', '[::]', '[fc00::1]', '[fd12:3456::1]', '[fe80::1]', '[ff02::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[::ffff:10.1.2.3]', '[::ffff:169.254.169.254]', '[::127.0.0.1]', '[64:ff9b::7f00:1]', '[2002:7f00:1::]', '[2001:db8::1]', '[2001:0:4136:e378:8000:63bf:3fff:fdd2]']) refused(`https://${host}`);
});

test('refuses local hostnames and single-label names', () => {
  for (const host of ['localhost', 'LOCALHOST.', 'app.localhost', 'odoo.local', 'metadata.internal', 'db.corp', 'odoo', 'odoo.lan']) refused(`https://${host}`);
});

test('address classifier agrees with the URL guard', () => {
  for (const a of ['10.0.0.1', '::1', '::ffff:192.168.0.1', 'fe80::1']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:93.184.216.34']) assert.equal(isPrivateAddress(a), false, a);
  assert.throws(() => assertPublicAddress('10.1.1.1'), (e) => e.code === 'ssrf_blocked');
  assert.throws(() => assertPublicAddress(undefined), (e) => e.code === 'ssrf_blocked');
});

test('DNS: one private answer among public ones refuses the lookup', async () => {
  const dns = (answers) => ({ resolve: async () => answers, fetchPinned: () => assert.fail('must not connect') });
  await assert.rejects(resolvePinned('odoo.example.com', dns(['93.184.216.34', '10.0.0.7'])), (e) => e.code === 'ssrf_blocked');
  await assert.rejects(resolvePinned('odoo.example.com', dns(['::ffff:127.0.0.1'])), (e) => e.code === 'ssrf_blocked');
  await assert.rejects(resolvePinned('odoo.example.com', dns([])), (e) => e.code === 'dns_failed');
  await assert.rejects(resolvePinned('odoo.example.com', { resolve: async () => { throw new Error('boom'); }, fetchPinned() {} }), (e) => e.code === 'dns_failed');
  assert.deepEqual(await resolvePinned('odoo.example.com', dns([{ address: '93.184.216.34', family: 4 }])), { address: '93.184.216.34', family: 4 });
  assert.equal(await resolvePinned('odoo.example.com', { mode: 'platform-egress-filtered' }), null);
});

test('a hostname that resolves to a private address never reaches Odoo (rebinding)', async () => {
  const h = makeHarness({ config: { dns: { resolve: async () => ['169.254.169.254'], fetchPinned: () => assert.fail('must not connect') } } });
  const res = await h.deliver(fixture('order.created'));
  assert.equal(res.status, 500);
  assert.equal(h.odoo.requests.length, 0);
  assert.equal(h.odoo.count('sale.order'), 0);
});

test('the connection goes to the checked address, never a fresh lookup', async () => {
  const h = makeHarness();
  assert.equal((await h.deliver(fixture('order.created'))).status, 202);
  assert.ok(h.fetched.length > 0);
  for (const f of h.fetched) assert.deepEqual({ address: f.pin.address, hostname: f.pin.hostname }, { address: '93.184.216.34', hostname: 'odoo.example.com' });
});

test('redirects are never followed: redirect:"manual" is sent and any 3xx is refused', async () => {
  let calls = 0;
  const h = makeHarness({
    config: {
      dns: {
        resolve: async () => ['93.184.216.34'],
        fetchPinned: async () => {
          calls += 1;
          return new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data' } });
        },
      },
    },
  });
  const res = await h.deliver(fixture('order.created'));
  assert.equal(res.status, 500);
  assert.equal(calls, 1, 'the redirect target is never requested');
  const seen = [];
  const h2 = makeHarness();
  await h2.deliver(fixture('order.created'));
  for (const r of h2.odoo.requests) seen.push(r.redirect);
  assert.ok(seen.length > 0 && seen.every((v) => v === 'manual'));
});

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { collectSecrets, createRedactor } from '../src/redact.mjs';
import { BridgeError } from '../src/errors.mjs';
import { CREDENTIALS, fixture, makeHarness } from './support/harness.mjs';

const SECRETS = ['EXAMPLE_ODOO_API_KEY_9f3a', 'EXAMPLE_ODOO_PASSWORD_7c1e', 'example_db', '7431'];

function leaks(text) {
  return SECRETS.filter((s) => String(text).includes(s));
}

test('exact secrets are masked in plain, JSON-escaped and URL-encoded form', () => {
  const r = createRedactor(['p@ss"w/ord']);
  for (const form of ['p@ss"w/ord', JSON.stringify('p@ss"w/ord').slice(1, -1), encodeURIComponent('p@ss"w/ord')]) {
    assert.ok(!r.text(`before ${form} after`).includes(form), form);
  }
});

test('structural patterns mask a JSON-RPC execute_kw body even when the secret is unknown', () => {
  const r = createRedactor([]);
  const body = JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service: 'object', method: 'execute_kw', args: ['prod_db', 12345, 'hunter2hunter2', 'sale.order', 'create', [[{}]]] } });
  const out = r.text(`upstream said: ${body}`);
  for (const s of ['prod_db', '12345', 'hunter2hunter2']) assert.ok(!out.includes(s), s);
  assert.ok(out.includes('sale.order'), 'non-secret context survives');
});

test('structural patterns mask bearer tokens, JWTs, PEM keys, key=value pairs and sensitive JSON keys', () => {
  const r = createRedactor([]);
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIVATE KEY-----';
  const jwt = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJl';
  const out = r.text(`Authorization: Bearer abcdef123456 ${jwt} ${pem} password=s3cret&x=1 {"api_key":"zzz","uid":9}`);
  for (const s of ['abcdef123456', jwt, 'MIIEvQIBADANBgkq', 's3cret', '"zzz"', '"uid":9']) assert.ok(!out.includes(s), s);
});

test('value() masks sensitive object keys at any depth and leaves benign data alone', () => {
  const r = createRedactor([]);
  const out = r.value({ ok: 'fine', nested: { password: 'p', list: [{ token: 't', sku: 'ABC' }] } });
  assert.equal(out.ok, 'fine');
  assert.equal(out.nested.password, r.MASK);
  assert.equal(out.nested.list[0].token, r.MASK);
  assert.equal(out.nested.list[0].sku, 'ABC');
});

test('error() returns a fresh error with no cause, no upstream body and a redacted message', () => {
  const r = createRedactor(['TOPSECRET123']);
  const upstream = Object.assign(new Error('failed with TOPSECRET123'), { cause: new Error('TOPSECRET123'), body: { password: 'TOPSECRET123' } });
  const out = r.error(upstream, 'odoo_error');
  assert.ok(out instanceof BridgeError);
  assert.equal(out.code, 'odoo_error');
  assert.equal(out.cause, undefined);
  assert.equal(out.body, undefined);
  assert.ok(!out.message.includes('TOPSECRET123'));
  assert.ok(!String(out.stack).includes('TOPSECRET123'));
  const again = r.error(new BridgeError('ssrf_blocked', 'host TOPSECRET123'));
  assert.equal(again.code, 'ssrf_blocked');
  assert.ok(!again.message.includes('TOPSECRET123'));
});

const PROSE = 'Jane Q. Contact <jane.contact@example.invalid> +1 555 0100, 1 Canary Lane';

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] upstream free text (a quoted contact) never appears on any exposed error surface`, async () => {
    const h = makeHarness({ protocol, odooOptions: { upstreamProse: PROSE } });
    const surfaces = [];
    const capture = (e) => surfaces.push(`${e.code}|${e.message}|${e.stack}|${JSON.stringify(e)}|${String(e.cause)}`);
    h.odoo.failNext('stock.quant', 'search_read', 'before-commit');
    await h.app.syncStock().catch(capture);
    h.odoo.failNext('sale.order', 'create', 'before-commit');
    await h.app.bridge.handleEvent(fixture('order.created')).catch(capture);
    // Wrong credentials make Odoo reply with its own prose too.
    const bad = makeHarness({ protocol, odooOptions: { upstreamProse: PROSE }, config: { odooCredentials: protocol === 'json2' ? { apiKey: 'WRONG_KEY_zzzzzz' } : { db: 'example_db', uid: 7431, password: 'WRONG_PASSWORD_zzzz' } } });
    await bad.app.bridge.handleEvent(fixture('order.created')).catch(capture);
    h.odoo.failNext('sale.order', 'create', 'before-commit');
    const res = await h.deliver({ ...fixture('order.created'), id: 'evt_prose', data: { ...fixture('order.created').data, id: 'ord_prose' } });
    surfaces.push(await res.text());
    assert.equal(surfaces.length, 4);
    for (const s of surfaces) {
      for (const part of ['Jane', 'jane.contact', 'example.invalid', '555 0100', 'Canary Lane']) assert.ok(!s.includes(part), `${part} leaked`);
    }
    assert.ok(surfaces.slice(0, 3).every((s) => /^odoo_/.test(s)), 'diagnostics are stable local codes');
  });
}

test('redactor.error never carries foreign messages: only the class name survives', () => {
  const out = createRedactor([]).error(Object.assign(new TypeError('quoted: jane.contact@example.invalid'), { cause: new Error('x') }), 'upstream_error');
  assert.equal(out.code, 'upstream_error');
  assert.equal(out.message, 'upstream_error: unexpected TypeError');
});

test('collectSecrets gathers Odoo credentials and every Storefront private-key field', () => {
  const secrets = collectSecrets({ odooCredentials: CREDENTIALS.jsonrpc, storefrontClientAuth: { privateKey: { d: 'D_VALUE_1234', p: 'P_VALUE_1234', kty: 'RSA' }, clientSecret: 'CLIENT_SECRET_1' } });
  for (const s of ['EXAMPLE_ODOO_PASSWORD_7c1e', 'example_db', '7431', 'D_VALUE_1234', 'P_VALUE_1234', 'CLIENT_SECRET_1']) assert.ok(secrets.includes(s), s);
  assert.ok(!secrets.includes('RSA'));
});

for (const protocol of ['json2', 'jsonrpc']) {
  test(`[${protocol}] an Odoo error that ECHOES the request body (credentials included) is redacted end to end`, async () => {
    const h = makeHarness({ protocol, odooOptions: { echoRequestInErrors: true } });
    h.odoo.failNext('sale.order', 'create', 'before-commit');
    const res = await h.deliver(fixture('order.created'));
    assert.equal(res.status, 500);
    assert.deepEqual(leaks(await res.text()), []);
    // The same failure surfaced to a direct caller (and so to any logger) is clean too.
    h.odoo.failNext('sale.order', 'create', 'before-commit');
    await assert.rejects(h.app.bridge.handleEvent({ ...fixture('order.created'), id: 'evt_direct', data: { ...fixture('order.created').data, id: 'ord_direct' } }), (e) => {
      assert.deepEqual(leaks(`${e.message}\n${e.stack}\n${JSON.stringify(e)}`), []);
      assert.equal(e.cause, undefined);
      return true;
    });
  });
}

test('the Storefront private key is redacted from errors thrown by a failing token exchange', async () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' });
  const h = makeHarness({
    config: {
      storefront: {
        baseUrl: 'https://storefront.example.com',
        clientAuth: { clientId: 'client_x', privateKey: jwk, kid: 'k1' },
        fetchImpl: async () => {
          throw new Error(`token endpoint down; request carried ${jwk.d} and ${JSON.stringify(jwk)}`);
        },
        sleep: async () => {},
      },
    },
  });
  await assert.rejects(h.app.syncStock(), (e) => {
    const all = `${e.message}\n${e.stack}\n${JSON.stringify(e)}`;
    assert.ok(!all.includes(jwk.d), 'private scalar leaked');
    assert.ok(!all.includes(JSON.stringify(jwk)), 'whole JWK leaked');
    return true;
  });
});

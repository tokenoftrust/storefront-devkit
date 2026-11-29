#!/usr/bin/env node
// Regenerates fixtures/deliveries.json: signed webhook deliveries produced by the Node
// connector-kit conventions (Web Crypto), so the Python verifier is checked against an
// independent implementation. TEST KEYS ONLY: they sign nothing real.
//   node apps/private/examples/python-webhook-verifier/scripts/make-fixtures.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../fixtures/deliveries.json', import.meta.url));
const ENDPOINT = 'https://connector.example.com/webhooks/tot';
const CREATED = 1_800_000_000;
const b64 = (bytes) => Buffer.from(bytes).toString('base64');

const body = JSON.stringify({
  specversion: '1.0',
  id: 'evt_fixture_0001',
  source: '/tenants/acme',
  type: 'com.tokenoftrust.storefront.order.created',
  time: '2027-01-15T08:00:00Z',
  datacontenttype: 'application/json',
  tenantid: 'acme',
  appinstallid: 'inst_fixture',
  dataschemaversion: '1',
  data: { orderId: 'ord_1' },
});

async function delivery(alg, keyid, algorithm, privateKey) {
  const digest = `sha-256=:${createHash('sha256').update(body).digest('base64')}:`;
  const params = `("@method" "@target-uri" "content-digest");created=${CREATED};keyid="${keyid}";alg="${alg}"`;
  const base = `"@method": POST\n"@target-uri": ${ENDPOINT}\n"content-digest": ${digest}\n"@signature-params": ${params}`;
  const signature = new Uint8Array(await crypto.subtle.sign(algorithm, privateKey, new TextEncoder().encode(base)));
  return { headers: { 'content-type': 'application/json', 'content-digest': digest, 'signature-input': `sig1=${params}`, signature: `sig1=:${b64(signature)}:` } };
}

const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const ed = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = async (key) => { const { key_ops: _o, ext: _e, ...jwk } = await crypto.subtle.exportKey('jwk', key); return jwk; };

const fixtures = {
  _note: 'TEST KEYS ONLY. Regenerate with scripts/make-fixtures.mjs.',
  endpoint: ENDPOINT,
  created: CREATED,
  body,
  webhookSigningKeys: {
    'rsa-key-1': { ...(await pub(rsa.publicKey)), kid: 'rsa-key-1' },
    'ed-key-1': { ...(await pub(ed.publicKey)), kid: 'ed-key-1' },
  },
  deliveries: {
    rsa: await delivery('rsa-v1_5-sha256', 'rsa-key-1', { name: 'RSASSA-PKCS1-v1_5' }, rsa.privateKey),
    ed25519: await delivery('ed25519', 'ed-key-1', { name: 'Ed25519' }, ed.privateKey),
  },
  clientKeys: {
    rsa: { private: { ...(await pub(rsa.privateKey)), kid: 'rsa-client' }, public: { ...(await pub(rsa.publicKey)), kid: 'rsa-client' } },
    ec: { private: { ...(await pub(ec.privateKey)), kid: 'ec-client' }, public: { ...(await pub(ec.publicKey)), kid: 'ec-client' } },
  },
};
writeFileSync(OUT, `${JSON.stringify(fixtures, null, 2)}\n`);
console.log(`wrote ${OUT}`);

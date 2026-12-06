import assert from 'node:assert/strict';
import test from 'node:test';
import { createOdooErpBridgeApp } from '../index.mjs';
import { resolveConfig } from '../src/config.mjs';
import { makeHarness } from './support/harness.mjs';

const invalid = (patch, field) => {
  const h = makeHarness();
  assert.throws(() => createOdooErpBridgeApp({ ...h.base, ...patch }), (e) => e.code === 'config_invalid' && (!field || e.message.includes(field)), JSON.stringify(Object.keys(patch)));
};

test('a valid config resolves, is frozen, and exposes no secret through the public bridge config', () => {
  const h = makeHarness();
  const cfg = resolveConfig(h.base);
  assert.ok(Object.isFrozen(cfg));
  assert.deepEqual(h.app.bridge.config, { tenant: 'acme', appInstallId: 'inst_01J9Z2R4H5T3W1P8D6F0K9M2C7', odooProtocol: 'json2' });
});

test('missing or blank tenant, appInstallId and webhookEndpoint fail at startup', () => {
  for (const key of ['tenant', 'appInstallId', 'webhookEndpoint']) {
    invalid({ [key]: undefined }, key);
    invalid({ [key]: '  ' }, key);
  }
});

test('DNS handling has no silent default: missing or partial dns is refused', () => {
  invalid({ dns: undefined }, 'dns');
  invalid({ dns: {} }, 'dns');
  invalid({ dns: { resolve: async () => [] } }, 'dns');
  invalid({ dns: { mode: 'system' } }, 'dns');
  const ok = createOdooErpBridgeApp({ ...makeHarness().base, dns: { mode: 'platform-egress-filtered' } });
  assert.ok(ok.bridge);
});

test('only the configured pseudonymous partner strategy exists; customerHash and email strategies are refused', () => {
  invalid({ partnerStrategy: undefined }, 'partnerStrategy');
  invalid({ partnerStrategy: { kind: 'customerHash' } }, 'partnerStrategy');
  invalid({ partnerStrategy: { kind: 'email', partnerId: 1 } }, 'partnerStrategy');
  invalid({ partnerStrategy: { kind: 'configured-pseudonym' } }, 'partnerStrategy');
  invalid({ partnerStrategy: { kind: 'configured-pseudonym', partnerId: '42' } }, 'partnerStrategy');
});

test('the Odoo base URL is SSRF-checked at startup', () => {
  const h = makeHarness();
  for (const odooBaseUrl of ['http://odoo.example.com', 'https://169.254.169.254', 'https://localhost', undefined]) {
    assert.throws(() => createOdooErpBridgeApp({ ...h.base, odooBaseUrl }), (e) => e.code === 'ssrf_blocked', String(odooBaseUrl));
  }
});

test('stock location map is mandatory and rejects bad ids, unspecified and quarantine collisions', () => {
  invalid({ stockLocationMap: undefined }, 'stockLocationMap');
  invalid({ stockLocationMap: {} }, 'stockLocationMap');
  invalid({ stockLocationMap: { abc: 'wh-main' } }, 'stockLocationMap');
  invalid({ stockLocationMap: { 11: 'unspecified' } }, 'stockLocationMap');
  invalid({ stockLocationMap: { 11: 'wh-main', 12: 'wh-q' } }, 'stockLocationMap'); // 12 is the quarantine bin
  invalid({ nonFulfillableOdooLocationIds: [11] }, 'stockLocationMap'); // 11 is mapped sellable
});

test('quarantine config is internally consistent', () => {
  const q = makeHarness().base.quarantine;
  invalid({ quarantine: { ...q, odooBinIds: [] } }, 'quarantine.odooBinIds');
  invalid({ quarantine: { ...q, receiveBinId: 99 } }, 'quarantine.receiveBinId');
  invalid({ quarantine: { ...q, pickingTypeId: 0 } }, 'quarantine.pickingTypeId');
  invalid({ quarantine: { ...q, storefrontLocationId: 'wh-main' } }, 'quarantine.storefrontLocationId');
  invalid({ quarantine: { ...q, resolveReturnLines: undefined } }, 'quarantine.resolveReturnLines');
});

test('Storefront auth is required, and its base URL must be https', () => {
  invalid({ storefront: { baseUrl: 'https://storefront.example.com' } }, 'storefront');
  invalid({ storefront: { baseUrl: 'http://storefront.example.com', auth: { getAccessToken: async () => 't' } } }, 'storefront.baseUrl');
});

test('error messages name the field and never the secret value', () => {
  const h = makeHarness();
  try {
    createOdooErpBridgeApp({ ...h.base, odooProtocol: 'jsonrpc', odooCredentials: { db: 'example_db', uid: 7431, password: '' } });
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e.message.includes('password'));
    assert.ok(!e.message.includes('example_db'));
  }
});

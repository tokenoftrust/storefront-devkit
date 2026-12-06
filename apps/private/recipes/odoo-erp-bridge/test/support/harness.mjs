// Shared test harness: a fully wired bridge over the offline Odoo and Storefront simulators.
import { readFileSync } from 'node:fs';
import { MemorySeenEventStore } from '../../vendor/connector-kit/index.js';
import { createOdooErpBridgeApp } from '../../index.mjs';
import { createSimulatedOdoo, SIM_BASE } from './simulated-odoo.mjs';
import { createSimulatedStorefront, SF_BASE } from './simulated-storefront.mjs';
import { createTestWebhookSigner } from './signing.mjs';

export const ENDPOINT = 'https://erp.integrations.example.com/webhooks/tot-orders';
export const INSTALL = 'inst_01J9Z2R4H5T3W1P8D6F0K9M2C7';
export const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}.cloudevent.json`, import.meta.url), 'utf8'));

export const CREDENTIALS = {
  json2: { apiKey: 'EXAMPLE_ODOO_API_KEY_9f3a' },
  jsonrpc: { db: 'example_db', uid: 7431, password: 'EXAMPLE_ODOO_PASSWORD_7c1e' },
};

export function makeHarness({ protocol = 'json2', config = {}, odooOptions = {}, quarantine = true } = {}) {
  const credentials = CREDENTIALS[protocol];
  const odoo = createSimulatedOdoo({ protocol, credentials, ...odooOptions });
  const storefront = createSimulatedStorefront();
  const signer = createTestWebhookSigner();
  const pod = odoo.seedProduct('PODS-MENTHOL-4PK');
  const kit = odoo.seedProduct('VAPE-KIT-STARTER');
  storefront.seedSku('PODS-MENTHOL-4PK');
  storefront.seedSku('VAPE-KIT-STARTER');
  storefront.declareLocation('wh-main');
  const fetched = [];
  const base = {
    tenant: 'acme',
    appInstallId: INSTALL,
    webhookEndpoint: ENDPOINT,
    authorizationMetadata: signer.keys,
    seenEvents: new MemorySeenEventStore(),    testMode: true,
    odooBaseUrl: SIM_BASE,
    odooProtocol: protocol,
    odooCredentials: credentials,
    dns: {
      resolve: async () => ['93.184.216.34'],
      fetchPinned: (url, init, pin) => {
        fetched.push({ url, pin });
        return odoo.fetchImpl(url, init);
      },
    },
    partnerStrategy: { kind: 'configured-pseudonym', partnerId: 42 },
    storefront: { baseUrl: SF_BASE, auth: { getAccessToken: async () => 'EXAMPLE_TOKEN' }, fetchImpl: storefront.fetchImpl, sleep: async () => {} },
    stockLocationMap: { 11: 'wh-main' },
    // Stock sync is a no-op without a declaration; most tests exercise it, so declare the location by default
    // (a test passes `exclusiveStock: undefined` to run the undeclared default).
    exclusiveStock: [{ locationId: 'wh-main', skus: '*' }],
    ...(quarantine
      ? { quarantine: { odooBinIds: [12], receiveBinId: 12, pickingTypeId: 3, sourceLocationId: 5, storefrontLocationId: 'odoo-quarantine', resolveReturnLines: async () => [{ sku: 'PODS-MENTHOL-4PK', quantity: 1 }] } }
      : {}),
    ...config,
  };
  const app = createOdooErpBridgeApp(base);
  const deliver = (event, opts = {}) => app.handleWebhook(signer.signDelivery(event, { endpoint: ENDPOINT, ...opts }));
  return { app, odoo, storefront, signer, deliver, fetched, base, pod, kit };
}

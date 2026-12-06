#!/usr/bin/env node
// Offline self-test: runs the whole bridge against the in-memory Odoo (both protocols) and Storefront
// simulators with zero credentials and zero network.   node self-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemorySeenEventStore } from './vendor/connector-kit/index.js';
import { createOdooErpBridgeApp, MemoryPublishedStockStore } from './index.mjs';
import { createSimulatedOdoo, SIM_BASE } from './test/support/simulated-odoo.mjs';
import { createSimulatedStorefront, SF_BASE } from './test/support/simulated-storefront.mjs';
import { createTestWebhookSigner } from './test/support/signing.mjs';

const loadFixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

export async function runSelfTest() {
    const endpoint = 'https://erp.integrations.example.com/webhooks/tot-orders';
  const results = {};

  for (const protocol of ['json2', 'jsonrpc']) {
    const credentials = protocol === 'json2' ? { apiKey: 'EXAMPLE_ODOO_API_KEY' } : { db: 'example_db', uid: 7, password: 'EXAMPLE_ODOO_PASSWORD' };
    const odoo = createSimulatedOdoo({ protocol, credentials });
    const storefront = createSimulatedStorefront();
    const signer = createTestWebhookSigner();
    const sku = (s) => odoo.seedProduct(s);
    const pod = sku('PODS-MENTHOL-4PK');
    const kit = sku('VAPE-KIT-STARTER');
    for (const s of ['PODS-MENTHOL-4PK', 'VAPE-KIT-STARTER']) storefront.seedSku(s);
    storefront.declareLocation('wh-main');
    odoo.seedQuant(pod, 11, 40);
    odoo.seedQuant(kit, 11, 12);
    odoo.seedQuant(pod, 12, 9); // quarantine bin: must never become sellable

    const app = createOdooErpBridgeApp({
      tenant: 'acme',
      appInstallId: 'inst_01J9Z2R4H5T3W1P8D6F0K9M2C7',
      webhookEndpoint: endpoint,
      authorizationMetadata: signer.keys,
      seenEvents: new MemorySeenEventStore(),
      publishedStock: new MemoryPublishedStockStore(),
      testMode: true,
      odooBaseUrl: SIM_BASE,
      odooProtocol: protocol,
      odooCredentials: credentials,
      dns: { resolve: async () => ['93.184.216.34'], fetchPinned: (url, init) => odoo.fetchImpl(url, init) },
      partnerStrategy: { kind: 'configured-pseudonym', partnerId: 42 },
      storefront: { baseUrl: SF_BASE, auth: { getAccessToken: async () => 'EXAMPLE_TOKEN' }, fetchImpl: storefront.fetchImpl, sleep: async () => {} },
      stockLocationMap: { 11: 'wh-main' },
      quarantine: { odooBinIds: [12], receiveBinId: 12, pickingTypeId: 3, sourceLocationId: 5, storefrontLocationId: 'odoo-quarantine', resolveReturnLines: async () => [{ sku: 'PODS-MENTHOL-4PK', quantity: 1 }] },
    });

    const created = await app.handleWebhook(signer.signDelivery(loadFixture('order.created.cloudevent.json'), { endpoint }));
    assert.equal(created.status, 202);
    assert.equal(odoo.count('sale.order'), 1);
    const redelivered = await app.handleWebhook(signer.signDelivery(loadFixture('order.created.cloudevent.json'), { endpoint }));
    assert.equal(redelivered.status, 200);
    assert.equal(odoo.count('sale.order'), 1);

    const wrongTenant = await app.handleWebhook(
      signer.signDelivery({ ...loadFixture('order.created.cloudevent.json'), id: 'evt_other_tenant', tenantid: 'other', source: '/tenants/other/storefront' }, { endpoint }),
    );
    assert.equal(wrongTenant.status, 403);

    assert.equal((await app.handleWebhook(signer.signDelivery(loadFixture('order.partially_fulfilled.cloudevent.json'), { endpoint }))).status, 202);
    assert.equal((await app.handleWebhook(signer.signDelivery(loadFixture('order.fulfilled.cloudevent.json'), { endpoint }))).status, 202);
    assert.equal(odoo.store['sale.order'][0].x_tot_fulfillment_status, 'fulfilled');

    await app.bridge.declareQuarantineLocation();
    assert.equal((await app.handleWebhook(signer.signDelivery(loadFixture('order.refunded.cloudevent.json'), { endpoint }))).status, 202);
    assert.equal(odoo.count('stock.picking'), 1);
    assert.equal(odoo.store['stock.picking'][0].location_dest_id, 12);

    const stock = await app.syncStock();
    assert.equal(stock.sent, 2);
    assert.equal(storefront.ledger.get('PODS-MENTHOL-4PK:wh-main'), 40);

    results[protocol] = { orders: odoo.count('sale.order'), pickings: odoo.count('stock.picking'), stockSent: stock.sent, wrongTenantStatus: wrongTenant.status };
  }
  return { ok: true, protocols: results };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (process.argv.includes('--self-test') || isMain) {
  const summary = await runSelfTest();
  console.log(JSON.stringify({ event: 'odoo-erp-bridge:self-test:passed', ...summary }));
}

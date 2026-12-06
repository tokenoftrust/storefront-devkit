// Odoo ERP Coexistence Bridge Recipe (Odoo 19 JSON-2 and pinned Odoo 18 JSON-RPC, zero PII):
// 1. Verifies signed Storefront order CloudEvents with the vendored connector-kit WebhookReceiver
//    (body digest + RFC 9421 asymmetric message signature, key lookup through AuthorizationMetadata)
//    bound to a MANDATORY tenant and appInstallId, so shared platform signing keys cannot admit an
//    event meant for another tenant or install (403 before any Odoo call).
// 2. Mirrors order.created into Odoo as a sale.order owned by ONE configured pseudonymous partner,
//    idempotent on the Odoo side (search-before-create on a deterministic reference + unique-key handling).
// 3. Records shipment status from order.partially_fulfilled / order.fulfilled. Odoo is non-fulfilling.
// 4. Routes quarantined returns only to configured non-fulfillable Odoo bins; syncs sellable Odoo stock
//    back to Storefront with quarantine and non-fulfillable Odoo locations excluded.
//
// Offline self-test (zero credentials, zero network) lives in self-test.mjs:
//   node self-test.mjs
import { WebhookReceiver } from './vendor/connector-kit/index.js';
import { createOdooBridge } from './src/bridge.mjs';

export { createOdooBridge } from './src/bridge.mjs';
export { BridgeError } from './src/errors.mjs';
export { resolveConfig } from './src/config.mjs';
export { assertSafeOdooBaseUrl, isPrivateAddress, isPrivateIPv4, isPrivateIPv6 } from './src/ssrf.mjs';
export { createRedactor } from './src/redact.mjs';
export { createOdooClient, isUniqueViolation } from './src/odoo-client.mjs';
export { externalRef } from './src/dto.mjs';
export { MemoryPublishedStockStore } from './src/published-stock.mjs';

/**
 * Builds the bridge and its webhook entry point. `config.tenant` and `config.appInstallId` are
 * mandatory (validated before anything is constructed) and are handed to WebhookReceiver.
 */
export function createOdooErpBridgeApp(config) {
  const bridge = createOdooBridge(config); // throws BridgeError('config_invalid') on any missing binding
  const receiver = new WebhookReceiver({
    endpoint: config.webhookEndpoint,
    keys: config.authorizationMetadata,
    tenant: config.tenant,
    appInstallId: config.appInstallId,
    seenEvents: config.seenEvents,
  });
  return {
    bridge,
    handleWebhook: (request) => receiver.handleRequest(request, (event) => bridge.handleEvent(event)),
    syncStock: () => bridge.syncStock(),
  };
}

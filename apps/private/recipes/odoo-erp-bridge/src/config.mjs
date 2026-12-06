// Explicit configuration for the bridge. Nothing here reads process.env or any ambient state: every
// value is passed in, so two tenants in one process can never see each other's secrets.
// Failure is always fail-closed at construction, and a message names the field, never its value.
import { MemorySeenEventStore } from '../vendor/connector-kit/index.js';
import { BridgeError } from './errors.mjs';
import { collectSecrets, createRedactor } from './redact.mjs';
import { assertSafeOdooBaseUrl } from './ssrf.mjs';

const fail = (field, why = 'invalid') => new BridgeError('config_invalid', `${field} ${why}`);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const positiveInt = (v) => Number.isSafeInteger(v) && v > 0;
const LOCATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function checkDns(dns) {
  if (dns?.mode === 'platform-egress-filtered') return { mode: 'platform-egress-filtered' };
  if (typeof dns?.resolve === 'function' && typeof dns?.fetchPinned === 'function') return dns;
  // No silent default: an unpinned connection to a resolved hostname is a DNS-rebinding hole.
  throw fail('dns', 'must be { resolve, fetchPinned } or { mode: "platform-egress-filtered" }');
}

function checkCredentials(protocol, c) {
  if (!c || typeof c !== 'object') throw fail('odooCredentials', 'required');
  if (protocol === 'json2') {
    if (!nonEmpty(c.apiKey)) throw fail('odooCredentials.apiKey', 'required for json2');
    if (c.db !== undefined && !nonEmpty(c.db)) throw fail('odooCredentials.db');
    return { apiKey: c.apiKey, ...(c.db ? { db: c.db } : {}) };
  }
  if (!nonEmpty(c.db)) throw fail('odooCredentials.db', 'required for jsonrpc');
  if (!positiveInt(c.uid)) throw fail('odooCredentials.uid', 'required for jsonrpc');
  if (!nonEmpty(c.password)) throw fail('odooCredentials.password', 'required for jsonrpc');
  return { db: c.db, uid: c.uid, password: c.password };
}

function checkPartner(strategy) {
  // The ONLY partner strategy: one configured, tenant-scoped, pseudonymous Odoo partner. V1 order events
  // carry no customer hash and no scope here grants customer PII, so there is nothing else to key on.
  if (strategy?.kind !== 'configured-pseudonym' || !positiveInt(strategy.partnerId)) {
    throw fail('partnerStrategy', 'must be { kind: "configured-pseudonym", partnerId: <odoo partner id> }');
  }
  return { kind: 'configured-pseudonym', partnerId: strategy.partnerId };
}

function checkLocations(map, excluded) {
  if (!map || typeof map !== 'object' || Object.keys(map).length === 0) throw fail('stockLocationMap', 'required');
  const out = new Map();
  for (const [odooId, storefrontId] of Object.entries(map)) {
    if (!/^[1-9][0-9]*$/.test(odooId)) throw fail('stockLocationMap', 'keys must be odoo location ids');
    if (typeof storefrontId !== 'string' || !LOCATION_ID.test(storefrontId) || storefrontId === 'unspecified') {
      throw fail('stockLocationMap', 'values must be declared storefront location ids');
    }
    // A quarantine or non-fulfillable bin mapped to a sellable location would leak it into availability.
    if (excluded.has(odooId)) throw fail('stockLocationMap', 'maps a quarantine or non-fulfillable odoo location to a sellable one');
    out.set(odooId, storefrontId);
  }
  return out;
}

function checkQuarantine(q, excluded, mapValues) {
  if (q === undefined) return null; // outbound QUARANTINE returns then fail closed at handling time
  const bins = Array.isArray(q.odooBinIds) ? q.odooBinIds : [];
  if (bins.length === 0 || !bins.every(positiveInt)) throw fail('quarantine.odooBinIds');
  if (!bins.includes(q.receiveBinId)) throw fail('quarantine.receiveBinId', 'must be one of odooBinIds');
  if (!positiveInt(q.pickingTypeId)) throw fail('quarantine.pickingTypeId');
  if (!positiveInt(q.sourceLocationId)) throw fail('quarantine.sourceLocationId');
  if (!LOCATION_ID.test(q.storefrontLocationId ?? '') || q.storefrontLocationId === 'unspecified') {
    throw fail('quarantine.storefrontLocationId');
  }
  if (mapValues.has(q.storefrontLocationId)) throw fail('quarantine.storefrontLocationId', 'is also a sellable location');
  if (typeof q.resolveReturnLines !== 'function') throw fail('quarantine.resolveReturnLines', 'required');
  for (const id of bins) excluded.add(String(id));
  return { ...q, odooBinIds: [...bins] };
}

/**
 * Operator declaration of the Storefront pairs for which Odoo is the EXCLUSIVE stock writer, the only pairs
 * zero reconciliation may touch (a quant Odoo deleted at zero). `[{ locationId, skus: ['A', 'B'] | '*' }]`.
 * Default: none, so nothing is ever zeroed by inference. Returns Map<locationId, Set<sku> | '*'>.
 */
function checkExclusiveStock(raw, mappedLocations) {
  const out = new Map();
  if (raw === undefined) return out;
  if (!Array.isArray(raw)) throw fail('exclusiveStock', 'must be an array of { locationId, skus }');
  for (const entry of raw) {
    if (!nonEmpty(entry?.locationId) || !mappedLocations.has(entry.locationId)) throw fail('exclusiveStock', 'locationId must be a mapped Storefront location');
    const skus = entry.skus;
    const valid = skus === '*' || (Array.isArray(skus) && skus.length > 0 && skus.every((sku) => nonEmpty(sku)));
    if (!valid) throw fail('exclusiveStock', 'skus must be a non-empty array of SKUs, or "*" for the whole location');
    const previous = out.get(entry.locationId);
    if (skus === '*' || previous === '*') out.set(entry.locationId, '*');
    else out.set(entry.locationId, new Set([...(previous ?? []), ...skus]));
  }
  return out;
}

/** Validates and normalises the bridge config. Returns a frozen object, or throws BridgeError('config_invalid'). */
export function resolveConfig(input = {}) {
  if (!nonEmpty(input.tenant)) throw fail('tenant', 'required (mandatory tenant binding)');
  if (!nonEmpty(input.appInstallId)) throw fail('appInstallId', 'required (mandatory install binding)');
  if (!nonEmpty(input.webhookEndpoint)) throw fail('webhookEndpoint', 'required');
  if (typeof input.authorizationMetadata?.resolveSigningKey !== 'function') throw fail('authorizationMetadata');
  const store = input.seenEvents;
  if (typeof store?.claim !== 'function' || typeof store?.release !== 'function') throw fail('seenEvents', 'required');
  if (input.testMode !== true && (store instanceof MemorySeenEventStore || store.durable !== true)) {
    throw fail('seenEvents', 'must be a durable store (durable: true); MemorySeenEventStore is refused outside testMode');
  }

  const odooProtocol = input.odooProtocol;
  if (odooProtocol !== 'json2' && odooProtocol !== 'jsonrpc') throw fail('odooProtocol', 'must be pinned to "json2" or "jsonrpc"');
  const odooBaseUrl = assertSafeOdooBaseUrl(input.odooBaseUrl, { allowedPorts: input.allowedPorts });
  const odooCredentials = checkCredentials(odooProtocol, input.odooCredentials);
  const dns = checkDns(input.dns);
  const partnerStrategy = checkPartner(input.partnerStrategy);

  const sf = input.storefront ?? {};
  if (!nonEmpty(sf.baseUrl) || !/^https:\/\//i.test(sf.baseUrl)) throw fail('storefront.baseUrl', 'must be https');
  const hasClientAuth = nonEmpty(sf.clientAuth?.clientId) && sf.clientAuth?.privateKey && nonEmpty(sf.clientAuth?.kid);
  if (!hasClientAuth && typeof sf.auth?.getAccessToken !== 'function') {
    throw fail('storefront', 'needs clientAuth { clientId, privateKey, kid } (private_key_jwt) or an auth provider');
  }

  const excluded = new Set();
  for (const id of input.nonFulfillableOdooLocationIds ?? []) {
    if (!positiveInt(id)) throw fail('nonFulfillableOdooLocationIds');
    excluded.add(String(id));
  }
  const rawQuarantine = input.quarantine;
  // Check quarantine bins first so they join the excluded set before the sellable map is validated.
  const quarantineBins = new Set(rawQuarantine ? (rawQuarantine.odooBinIds ?? []).map(String) : []);
  for (const id of quarantineBins) excluded.add(id);
  const stockLocationMap = checkLocations(input.stockLocationMap, excluded);
  const quarantine = checkQuarantine(rawQuarantine, excluded, new Set(stockLocationMap.values()));
  const exclusiveStock = checkExclusiveStock(input.exclusiveStock, new Set(stockLocationMap.values()));

  const redactor = createRedactor(collectSecrets({ odooCredentials, storefrontClientAuth: sf.clientAuth }));
  return Object.freeze({
    tenant: input.tenant,
    appInstallId: input.appInstallId,
    webhookEndpoint: input.webhookEndpoint,
    authorizationMetadata: input.authorizationMetadata,
    seenEvents: store,
    exclusiveStock,
    testMode: input.testMode === true,
    odooBaseUrl,
    odooProtocol,
    odooCredentials,
    dns,
    partnerStrategy,
    storefront: sf,
    stockLocationMap,
    excludedOdooLocationIds: excluded,
    quarantine,
    fetchImpl: input.fetchImpl ?? fetch,
    now: input.now ?? (() => new Date()),
    redactor,
  });
}

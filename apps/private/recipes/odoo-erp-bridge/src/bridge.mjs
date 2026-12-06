// Domain logic: Storefront order events -> Odoo (zero PII, idempotent on the Odoo side), and sellable
// Odoo stock -> Storefront. Odoo is NON-FULFILLING: shipment status only ever flows Storefront -> Odoo
// from order.fulfilled / order.partially_fulfilled (orders:webhook); Odoo never receives a ship-to
// address and this app holds neither fulfillment:process nor orders:read-recipient.
import { ApiClient, ApiError, ConnectorAuthClient, deriveIdempotencyKey } from '../vendor/connector-kit/index.js';
import {
  buildQuarantinePickingVals,
  buildSaleOrderVals,
  buildStatusVals,
  externalRef,
  odooVersionFor,
  pickOrderLines,
} from './dto.mjs';
import { BridgeError } from './errors.mjs';
import { createOdooClient, isUniqueViolation } from './odoo-client.mjs';
import { resolveConfig } from './config.mjs';

const TYPE_PREFIX = 'com.tokenoftrust.storefront.';
const FULFILLMENT_RANK = { none: 0, partial: 1, fulfilled: 2 };
const LEVELS_BATCH = 250;
const QUANT_PAGE = 1000;

function storefrontRequester(config) {
  const sf = config.storefront;
  const auth =
    sf.auth ??
    new ConnectorAuthClient({
      origin: sf.clientAuth.origin ?? sf.baseUrl,
      tenant: config.tenant,
      clientId: sf.clientAuth.clientId,
      authMethod: 'private_key_jwt',
      privateKey: sf.clientAuth.privateKey,
      kid: sf.clientAuth.kid,
      scopes: ['orders:read-minimal', 'inventory:read', 'inventory:write'],
      fetch: sf.fetchImpl ?? config.fetchImpl,
    });
  const api = new ApiClient({
    origin: sf.baseUrl,
    tenant: config.tenant,
    auth,
    ...(sf.retry ? { retry: sf.retry } : {}),
    ...(sf.sleep ? { sleep: sf.sleep } : {}),
    fetch: sf.fetchImpl ?? config.fetchImpl,
  });
  return async function request(method, path, { query, body, idempotencyKey } = {}) {
    try {
      const res = await api.request({ method, path, query, body, idempotencyKey });
      return { status: res.status, ok: true, body: res.body };
    } catch (err) {
      if (err instanceof ApiError) return { status: err.status, ok: false, body: { code: err.code, ...(err.index !== undefined ? { index: err.index } : {}) } };
      throw config.redactor.error(err, 'storefront_unreachable');
    }
  };
}

/**
 * @param {object} rawConfig see src/config.mjs
 */
export function createOdooBridge(rawConfig) {
  const config = resolveConfig(rawConfig);
  const odoo = createOdooClient({
    baseUrl: config.odooBaseUrl,
    protocol: config.odooProtocol,
    credentials: config.odooCredentials,
    dns: config.dns,
    fetchImpl: config.fetchImpl,
    redactor: config.redactor,
  });
  const storefront = storefrontRequester(config);

  async function findOne(model, domain, fields) {
    const rows = await odoo.searchRead(model, domain, fields, { limit: 1 });
    return rows?.[0] ?? null;
  }

  /** Search-before-create on the deterministic external reference, tolerating a unique-key race. */
  async function ensureRecord(model, refField, ref, fields, vals) {
    const domain = [[refField, '=', ref]];
    const existing = await findOne(model, domain, fields);
    if (existing) return { record: existing, created: false };
    try {
      const id = await odoo.create(model, vals);
      return { record: { id }, created: true };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const winner = await findOne(model, domain, fields);
      if (!winner) throw err;
      return { record: winner, created: false };
    }
  }

  async function productIdsFor(skus) {
    const unique = [...new Set(skus)];
    const rows = unique.length ? await odoo.searchRead('product.product', [['default_code', 'in', unique]], ['id', 'default_code']) : [];
    const ids = new Map(rows.map((r) => [r.default_code, r.id]));
    const missing = unique.filter((s) => !ids.has(s));
    if (missing.length) throw new BridgeError('unknown_sku', `${missing.length} sku(s) not in odoo`);
    return ids;
  }

  function assertBound(event) {
    // Defence in depth behind WebhookReceiver: handlers called directly are bound to the same pair.
    if (event?.tenantid !== config.tenant || event?.appinstallid !== config.appInstallId) {
      throw new BridgeError('tenant_mismatch', 'event is not for this tenant and install');
    }
  }

  async function orderLinesFor(data) {
    if (Array.isArray(data.lineItems) && data.lineItems.length > 0) return pickOrderLines(data);
    // orders:read-minimal: hydrate the minimized order when the event carries no lines.
    const res = await storefront('GET', `/orders/${encodeURIComponent(data.id)}`);
    if (!res.ok) throw new BridgeError('order_hydration_failed', `status ${res.status}`);
    return pickOrderLines({ id: data.id, lineItems: res.body?.lineItems });
  }

  const handlers = {
    async 'order.created'(event) {
      const { orderId, lines } = await orderLinesFor(event.data);
      if (lines.length === 0) throw new BridgeError('invalid_event', 'order has no lines');
      const ref = externalRef('order', config.tenant, orderId);
      const existing = await findOne('sale.order', [['client_order_ref', '=', ref]], ['id', 'state']);
      if (existing) return { action: 'exists', odooOrderId: existing.id };
      const productIds = await productIdsFor(lines.map((l) => l.sku));
      const vals = buildSaleOrderVals({ partnerId: config.partnerStrategy.partnerId, ref, eventId: event.id, orderId, lines, productIds });
      const { record, created } = await ensureRecord('sale.order', 'client_order_ref', ref, ['id', 'state'], vals);
      return { action: created ? 'created' : 'exists', odooOrderId: record.id };
    },

    async 'order.partially_fulfilled'(event) {
      return recordFulfillment(event, 'partial');
    },

    async 'order.fulfilled'(event) {
      return recordFulfillment(event, 'fulfilled');
    },

    async 'order.cancelled'(event) {
      const { orderId } = pickOrderLines({ id: event.data?.id });
      const order = await mirroredOrder(orderId);
      if (order.state === 'cancel') return { action: 'unchanged', odooOrderId: order.id };
      await odoo.call('sale.order', 'action_cancel', [order.id]);
      return { action: 'cancelled', odooOrderId: order.id };
    },

    async 'order.refunded'(event) {
      const { orderId, refundId, returnDisposition } = event.data ?? {};
      if (typeof orderId !== 'string' || typeof refundId !== 'string') throw new BridgeError('invalid_event', 'refund ids');
      // Only a quarantined return moves goods here. A refund never restocks, and restocked/damaged
      // dispositions are Storefront-native; none of them writes anything into Odoo stock.
      if (returnDisposition !== 'quarantined') return { action: 'no-stock-effect', disposition: returnDisposition ?? 'none' };
      return receiveQuarantinedReturn({ orderId, refundId });
    },
  };

  async function mirroredOrder(orderId) {
    const ref = externalRef('order', config.tenant, orderId);
    const order = await findOne('sale.order', [['client_order_ref', '=', ref]], ['id', 'state', 'x_tot_fulfillment_status']);
    // Not mirrored yet (order.created still in flight): fail so the sender redelivers.
    if (!order) throw new BridgeError('order_not_mirrored', 'order.created has not been applied');
    return order;
  }

  async function recordFulfillment(event, status) {
    const { orderId } = pickOrderLines({ id: event.data?.id });
    const order = await mirroredOrder(orderId);
    const current = order.x_tot_fulfillment_status || 'none';
    // Monotonic: a late or replayed partial never rolls a fulfilled order back.
    if ((FULFILLMENT_RANK[current] ?? 0) >= FULFILLMENT_RANK[status]) return { action: 'unchanged', odooOrderId: order.id, status: current };
    await odoo.write('sale.order', [order.id], buildStatusVals({ status, eventId: event.id }));
    return { action: 'status-recorded', odooOrderId: order.id, status };
  }

  async function receiveQuarantinedReturn({ orderId, refundId }) {
    const q = config.quarantine;
    // Fail closed BEFORE any Odoo call: a quarantined return never lands in sellable stock.
    if (!q) throw new BridgeError('quarantine_unconfigured', 'quarantined return needs configured non-fulfillable bins');
    const returned = await q.resolveReturnLines({ orderId, refundId });
    const lines = pickOrderLines({ id: orderId, lineItems: returned }).lines;
    if (lines.length === 0) throw new BridgeError('return_lines_unavailable', 'no lines to receive');
    const ref = externalRef('refund', config.tenant, refundId);
    const productIds = await productIdsFor(lines.map((l) => l.sku));
    const vals = buildQuarantinePickingVals({ ref, pickingTypeId: q.pickingTypeId, sourceLocationId: q.sourceLocationId, binId: q.receiveBinId, lines, productIds, odooVersion: odooVersionFor(config.odooProtocol) });
    if (!config.excludedOdooLocationIds.has(String(vals.location_dest_id))) {
      throw new BridgeError('quarantine_unconfigured', 'destination is not a configured quarantine bin');
    }
    // Step 1: the picking (one atomic create with its moves). Step 2: validate it. A failure between
    // them leaves a draft picking that the retry finds by reference and validates, never a second one.
    const { record, created } = await ensureRecord('stock.picking', 'x_tot_event_id', ref, ['id', 'state', 'location_dest_id'], vals);
    const destOf = (row) => String(Array.isArray(row.location_dest_id) ? row.location_dest_id[0] : row.location_dest_id);
    // A record found by reference must itself be bound for a quarantine bin; one we just created was built
    // with the configured bin and is re-read below after validation.
    if (!created && (record.location_dest_id === undefined || !config.excludedOdooLocationIds.has(destOf(record)))) {
      throw new BridgeError('quarantine_unconfigured', 'existing picking is not bound for a quarantine bin');
    }
    if (record.state !== 'done') {
      await odoo.call('stock.picking', 'button_validate', [record.id]);
      // button_validate can answer with a wizard (backorder, immediate transfer) BEFORE anything is done, and
      // a non-error reply proves nothing. Acknowledge only what Odoo itself reports: done, in a quarantine bin.
      // Otherwise fail so the sender redelivers; the retry finds this same picking by reference.
      const after = await findOne('stock.picking', [['id', '=', record.id]], ['id', 'state', 'location_dest_id']);
      if (after?.state !== 'done') throw new BridgeError('quarantine_validation_incomplete', 'picking is not done after validation');
      if (!config.excludedOdooLocationIds.has(destOf(after))) throw new BridgeError('quarantine_unconfigured', 'validated picking is not in a quarantine bin');
    }
    return { action: created ? 'quarantine-received' : 'quarantine-resumed', odooPickingId: record.id };
  }

  async function assertStorefrontLocations() {
    const res = await storefront('GET', '/inventory/locations');
    if (!res.ok) throw new BridgeError('storefront_locations_unavailable', `status ${res.status}`);
    const byId = new Map((res.body?.items ?? []).map((l) => [l.locationId, l]));
    for (const id of new Set(config.stockLocationMap.values())) {
      const loc = byId.get(id);
      if (!loc || loc.status !== 'active' || loc.isFulfillable !== true) {
        throw new BridgeError('storefront_location_invalid', 'a mapped sellable location is not an active fulfillable location');
      }
    }
    const qLoc = config.quarantine && byId.get(config.quarantine.storefrontLocationId);
    if (qLoc && qLoc.isFulfillable !== false) {
      throw new BridgeError('storefront_location_invalid', 'the quarantine location is fulfillable');
    }
  }

  async function readSellableQuantities() {
    const mapped = [...config.stockLocationMap.keys()].map(Number);
    const excluded = [...config.excludedOdooLocationIds].map(Number);
    const domain = [['location_id', 'in', mapped], ...(excluded.length ? [['location_id', 'not in', excluded]] : [])];
    const rows = [];
    for (let offset = 0; ; offset += QUANT_PAGE) {
      const page = await odoo.searchRead('stock.quant', domain, ['product_id', 'location_id', 'quantity'], { limit: QUANT_PAGE, offset });
      rows.push(...page);
      if (page.length < QUANT_PAGE) break;
    }
    let excludedRows = 0;
    const kept = [];
    for (const row of rows) {
      const locId = String(Array.isArray(row.location_id) ? row.location_id[0] : row.location_id);
      // Re-checked client side: never trust a server filter to keep quarantine stock out of availability.
      if (config.excludedOdooLocationIds.has(locId) || !config.stockLocationMap.has(locId)) {
        excludedRows += 1;
        continue;
      }
      kept.push({ productId: Array.isArray(row.product_id) ? row.product_id[0] : row.product_id, locId, quantity: Number(row.quantity) });
    }
    const productIds = [...new Set(kept.map((r) => r.productId))];
    const products = productIds.length ? await odoo.searchRead('product.product', [['id', 'in', productIds]], ['id', 'default_code']) : [];
    const skuById = new Map(products.map((p) => [p.id, p.default_code]));
    const totals = new Map();
    for (const row of kept) {
      const sku = skuById.get(row.productId);
      if (typeof sku !== 'string' || sku === '' || !Number.isFinite(row.quantity)) continue;
      const key = JSON.stringify([sku, config.stockLocationMap.get(row.locId)]);
      totals.set(key, (totals.get(key) ?? 0) + row.quantity);
    }
    const items = [...totals].map(([key, qty]) => {
      const [sku, locationId] = JSON.parse(key);
      return { sku, locationId, onHand: Math.max(0, Math.floor(qty)) };
    });
    return { items, excludedRows };
  }

  /**
   * Odoo deletes a quant when its quantity reaches zero, so a SKU that moved wholly to quarantine (or was
   * sold out) simply VANISHES from the sellable read and would keep its last published quantity. After a
   * COMPLETE Odoo read, every pair Storefront still shows above zero at a bridge-owned location and that
   * is absent from the sellable set is reconciled to zero. Nothing from the excluded locations is imported.
   */
  async function loadLedger() {
    const ledger = new Map();
    for (const locationId of new Set(config.stockLocationMap.values())) {
      ledger.set(locationId, new Map((await config.publishedStock.list(locationId)).map((e) => [e.sku, e])));
    }
    return ledger;
  }

  async function vanishedPairs(items, ledger) {
    const pairKey = (sku, locationId) => JSON.stringify([sku, locationId]);
    const sellable = new Set(items.map((it) => pairKey(it.sku, it.locationId)));
    const stale = [];
    for (const [locationId, entries] of ledger) {
      // Only pairs THIS install published are ours to zero; the mirror carries no source, so a SKU
      // another system stocks here (or one never published by this bridge) is left untouched.
      if (entries.size === 0) continue;
      let cursor;
      for (let page = 0; page < 1000; page += 1) {
        const res = await storefront('GET', '/inventory', { query: { locationId, limit: 100, ...(cursor ? { cursor } : {}) } });
        if (!res.ok) throw new BridgeError('storefront_levels_unavailable', `status ${res.status}`);
        for (const row of res.body?.items ?? []) {
          const entry = typeof row.sku === 'string' ? entries.get(row.sku) : undefined;
          if (!entry) continue;
          const mirror = row.mirror?.locationId === locationId ? row.mirror : null;
          const balance = Number.isSafeInteger(mirror?.balance) ? mirror.balance : 0;
          // A pending entry (outcome of its PUT unknown) counts as ours only if the mirror proves our write:
          // exactly the quantity we sent, as of our observation or later. Anything else stays unowned.
          if (entry.state === 'pending' && !(mirror && balance === entry.onHand && Date.parse(mirror.asOf) >= Date.parse(entry.observedAt))) continue;
          if (balance > 0 && !sellable.has(pairKey(row.sku, locationId))) stale.push({ sku: row.sku, locationId, onHand: 0 });
        }
        cursor = res.body?.nextCursor;
        if (!cursor) break;
        if (page === 999) throw new BridgeError('storefront_levels_unavailable', 'too many pages');
      }
      // Unproven pending entries that this sync is not republishing were rejected or never landed: forget them.
      const staleHere = new Set(stale.filter((st) => st.locationId === locationId).map((st) => st.sku));
      const drop = [...entries.values()].filter((e) => e.state === 'pending' && !staleHere.has(e.sku) && !sellable.has(pairKey(e.sku, locationId))).map((e) => e.sku);
      if (drop.length) {
        await config.publishedStock.remove(locationId, drop);
        for (const sku of drop) entries.delete(sku);
      }
    }
    return stale;
  }

  return {
    config: { tenant: config.tenant, appInstallId: config.appInstallId, odooProtocol: config.odooProtocol },

    /** Routes one VERIFIED event. Throws on failure so WebhookReceiver releases the replay claim. */
    async handleEvent(event) {
      assertBound(event);
      const type = typeof event.type === 'string' && event.type.startsWith(TYPE_PREFIX) ? event.type.slice(TYPE_PREFIX.length) : '';
      const handler = Object.hasOwn(handlers, type) ? handlers[type] : null;
      if (!handler) return { action: 'ignored', type };
      try {
        return await handler(event);
      } catch (err) {
        throw config.redactor.error(err);
      }
    },

    /** Declares the non-fulfillable Storefront location that mirrors the Odoo quarantine bin. */
    async declareQuarantineLocation(name = 'Odoo quarantine (non-fulfillable)') {
      const q = config.quarantine;
      if (!q) throw new BridgeError('quarantine_unconfigured', 'no quarantine configured');
      return storefront('PUT', `/inventory/locations/${encodeURIComponent(q.storefrontLocationId)}`, {
        body: { name, kind: 'warehouse', isFulfillable: false, status: 'active' },
      });
    },

    /**
     * Sellable Odoo on-hand -> Storefront (`PUT /inventory/levels`). Quarantine and non-fulfillable Odoo
     * locations are excluded before any quantity is summed.
     */
    async syncStock() {
      await assertStorefrontLocations();
      const read = await readSellableQuantities();
      const { excludedRows } = read;
      const ledger = await loadLedger();
      const stale = await vanishedPairs(read.items, ledger);
      const items = [...read.items, ...stale];
      const pairKey = (it) => JSON.stringify([it.sku, it.locationId]);
      const fromOdoo = new Set(read.items.map(pairKey));
      const observedAt = config.now().toISOString();
      const byLocation = (list) => {
        const groups = new Map();
        for (const it of list) groups.set(it.locationId, [...(groups.get(it.locationId) ?? []), it]);
        return groups;
      };
      const record = async (list, state) => {
        for (const [locationId, group] of byLocation(list)) {
          const entries = group.map((it) => ({ sku: it.sku, state, onHand: it.onHand, observedAt: it.observedAt }));
          await config.publishedStock.put(locationId, entries);
          for (const e of entries) ledger.get(locationId).set(e.sku, e);
        }
      };
      const forget = async (list) => {
        for (const [locationId, group] of byLocation(list)) {
          await config.publishedStock.remove(locationId, group.map((it) => it.sku));
          for (const it of group) ledger.get(locationId).delete(it.sku);
        }
      };
      const skipped = [];
      let sent = 0;
      for (let i = 0; i < items.length; i += LEVELS_BATCH) {
        let batch = items.slice(i, i + LEVELS_BATCH).map((it) => ({ ...it, observedAt }));
        // Pending intent BEFORE the PUT, for pairs read from Odoo that are not already owned. It is not
        // ownership: it is promoted only when Storefront accepts the write (or later proves it), and removed
        // when Storefront definitively rejects it, so a rejected write can never claim a foreign balance.
        const intents = batch.filter((it) => fromOdoo.has(pairKey(it)) && ledger.get(it.locationId)?.get(it.sku)?.state !== 'owned');
        const intentKeys = new Set(intents.map(pairKey));
        await record(intents, 'pending');
        for (let attempt = 0; batch.length > 0 && attempt < 25; attempt += 1) {
          const key = await deriveIdempotencyKey('odoo-levels', config.tenant, config.appInstallId, batch);
          const res = await storefront('PUT', '/inventory/levels', { body: { items: batch }, idempotencyKey: key });
          if (res.ok) {
            sent += batch.length;
            await record(batch.filter((it) => fromOdoo.has(pairKey(it))), 'owned');
            await forget(batch.filter((it) => !fromOdoo.has(pairKey(it)))); // reconciled to zero: no longer ours
            break;
          }
          // One catalog-unknown SKU refuses the whole atomic batch and names its index: drop it, retry.
          if (res.status === 422 && res.body.code === 'unknown-sku' && Number.isInteger(res.body.index) && batch[res.body.index]) {
            const dropped = batch[res.body.index];
            skipped.push(dropped.sku);
            if (intentKeys.has(pairKey(dropped))) await forget([dropped]);
            batch = batch.filter((_, idx) => idx !== res.body.index);
            continue;
          }
          // A definitive rejection (4xx other than timeout/conflict/rate-limit) means nothing was written:
          // forget the intents. Anything else (5xx, network) is ambiguous: keep them pending for the mirror to settle.
          if (res.status >= 400 && res.status < 500 && ![408, 409, 425, 429].includes(res.status)) {
            await forget(batch.filter((it) => intentKeys.has(pairKey(it))));
          }
          throw new BridgeError('storefront_levels_refused', `status ${res.status} ${res.body.code ?? ''}`.trim());
        }
      }
      return { sent, skipped, excludedRows, zeroed: stale.length };
    },
  };
}

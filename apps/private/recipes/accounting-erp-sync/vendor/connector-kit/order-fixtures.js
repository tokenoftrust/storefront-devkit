// Canonical Storefront wire-shape order fixtures and offline test double.
// Matches Storefront's Order mapper (`orderMapper.ts`): order line items never
// carry `lineId` (only `FulfillmentAssignment.lines` carry `lineId`).
// Zero dependencies, runtime-neutral ESM.

const OPT_OUT_CHANNELS = new Set(['email', 'sms', 'all']);
const OPT_OUT_REASONS = new Set(['unsubscribe', 'hard_bounce', 'spam_complaint', 'carrier_stop']);
const RFC3339_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/i;
const TRACKING_NUMBER_RE = /^[A-Z0-9]{6,40}$/;

export const DEFAULT_TEST_CARRIERS = Object.freeze([
  Object.freeze({ code: 'UPS', name: 'UPS', region: 'US', pactEligible: true, adultSignature: 'supported', trackingHosts: Object.freeze(['www.ups.com']) }),
  Object.freeze({ code: 'FEDEX', name: 'FedEx', region: 'US', pactEligible: true, adultSignature: 'supported', trackingHosts: Object.freeze(['www.fedex.com']) }),
  Object.freeze({ code: 'USPS', name: 'USPS', region: 'US', pactEligible: false, adultSignature: 'unsupported', trackingHosts: Object.freeze(['tools.usps.com']) }),
]);

export const DEFAULT_TEST_RECIPIENT = Object.freeze({
  name: 'A Person',
  line1: '1 Main St',
  city: 'Austin',
  region: 'TX',
  postalCode: '78701',
  country: 'US',
});

function roundCents(value) {
  return Math.round(Number(`${value}e2`)) / 100;
}

/**
 * Canonical `Order.lineItems[]` item matching Storefront's wire contract.
 * Refuses `lineId` fail-closed: only `FulfillmentAssignment.lines` carry `lineId`.
 */
export function contractOrderLineItem(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('contractOrderLineItem expects an object');
  }
  if (Object.hasOwn(overrides, 'lineId') && overrides.lineId !== undefined) {
    throw new TypeError('Contract order line items do not carry lineId; only FulfillmentAssignment.lines carry lineId');
  }
  const sku = overrides.sku ?? 'SKU-A';
  const quantity = overrides.quantity ?? 1;
  const item = { sku, quantity };
  if (overrides.handle !== undefined) item.handle = overrides.handle;
  if (overrides.unitPrice !== undefined) item.unitPrice = overrides.unitPrice;
  if (overrides.lineTotal !== undefined) {
    item.lineTotal = overrides.lineTotal;
  } else if (typeof overrides.unitPrice === 'number' && Number.isFinite(overrides.unitPrice)) {
    item.lineTotal = roundCents(overrides.unitPrice * quantity);
  }
  if (overrides.weightGrams !== undefined) item.weightGrams = overrides.weightGrams;
  return item;
}

/**
 * Canonical Storefront `GET /orders/{orderId}` payload matching `orderMapper.ts`.
 * Validates every `lineItems` element so `lineId` cannot leak into order fixtures.
 */
export function contractOrder(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('contractOrder expects an object');
  }
  const { lineItems: rawLineItems, ...rest } = overrides;
  const lineItems = rawLineItems === undefined
    ? [
        contractOrderLineItem({ sku: 'SKU-A', quantity: 2, unitPrice: 15, lineTotal: 30 }),
        contractOrderLineItem({ sku: 'SKU-B', quantity: 1, unitPrice: 20, lineTotal: 20 }),
      ]
    : rawLineItems.map((line) => contractOrderLineItem(line));

  const id = rest.id ?? 'ord_1';
  const base = {
    id,
    orderNumber: '1001',
    displayOrderNumber: '#1001',
    status: 'created',
    currency: 'USD',
    customerHash: 'cust_hash_fixture_1',
    subtotal: 50,
    shipping: 6.38,
    tax: 2.84,
    shippingLabel: 'Standard Ground',
    total: 59.22,
    lineItems,
    createdAt: '2026-12-01T00:00:00Z',
  };

  const out = { ...base, ...rest, id, lineItems };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

/**
 * Named contract-shaped Storefront order fixtures covering realistic USD totals,
 * discounts, duplicate SKUs at distinct prices, rounding remainders, and non-USD.
 */
export const CONTRACT_ORDER_FIXTURES = Object.freeze({
  standard: (overrides = {}) => contractOrder(overrides),
  discounted: (overrides = {}) =>
    contractOrder({
      id: 'ord_discounted',
      orderNumber: '1002',
      displayOrderNumber: '#1002',
      subtotal: 50,
      shipping: 5,
      tax: 4,
      total: 49,
      shippingLabel: 'Standard Shipping',
      lineItems: [
        { sku: 'SKU-A', quantity: 1, unitPrice: 30, lineTotal: 30 },
        { sku: 'SKU-B', quantity: 1, unitPrice: 20, lineTotal: 20 },
      ],
      ...overrides,
    }),
  duplicateSkuMultiPrice: (overrides = {}) =>
    contractOrder({
      id: 'ord_dup_sku',
      orderNumber: '1003',
      displayOrderNumber: '#1003',
      subtotal: 60,
      shipping: 5,
      tax: 4,
      total: 69,
      shippingLabel: 'Standard Shipping',
      lineItems: [
        { sku: 'SKU-A', quantity: 1, unitPrice: 30, lineTotal: 30 },
        { sku: 'SKU-A', quantity: 1, unitPrice: 10, lineTotal: 10 },
        { sku: 'SKU-B', quantity: 1, unitPrice: 20, lineTotal: 20 },
      ],
      ...overrides,
    }),
  roundingRemainder: (overrides = {}) =>
    contractOrder({
      id: 'ord_rounding',
      orderNumber: '1004',
      displayOrderNumber: '#1004',
      subtotal: 30,
      shipping: 5,
      tax: 4,
      total: 39,
      shippingLabel: 'Standard Shipping',
      lineItems: [
        { sku: 'SKU-A', quantity: 3, lineTotal: 10 },
        { sku: 'SKU-B', quantity: 1, unitPrice: 20, lineTotal: 20 },
      ],
      ...overrides,
    }),
  nonUsd: (overrides = {}) =>
    contractOrder({
      id: 'ord_eur',
      orderNumber: '1005',
      displayOrderNumber: '#1005',
      currency: 'EUR',
      subtotal: 50,
      shipping: 5,
      tax: 4,
      total: 59,
      shippingLabel: 'International Standard',
      ...overrides,
    }),
});

/** Canonical `FulfillmentAssignment` as `GET /fulfillment/assignments` returns it. */
export function fulfillmentAssignment(overrides = {}) {
  return {
    assignmentId: 'asg_1',
    orderId: 'ord_1',
    stage: 'preview',
    eventVersion: 3,
    assignedAt: '2026-11-21T00:00:00Z',
    purchaseId: 'pur_1',
    lineItems: [{ sku: 'SKU-A', quantity: 2 }],
    locationId: 'loc-starter-test',
    allowedCarriers: ['UPS', 'FEDEX'],
    adultSignatureRequired: true,
    lines: [{ lineId: 'l1', sku: 'SKU-A', locationId: 'loc-starter-test', quantity: 2, shipped: 0, cancelled: 0, remaining: 2 }],
    ...overrides,
  };
}

/**
 * Canonical offline test double for `tot.call` (Storefront `/api/apps/v1`).
 * Derives `GET /orders/{orderId}` without `lineId` on `order.lineItems` so tests
 * match live `orderMapper.ts` wire shapes. Supports `extraRoutes` for connector-
 * specific test fault injection without duplicating Storefront boilerplate.
 */
export function createFakeStorefront({
  assignments = [],
  orders = new Map(),
  contacts = {},
  products = [],
  carriers = DEFAULT_TEST_CARRIERS,
  recipient = DEFAULT_TEST_RECIPIENT,
  catalogSkus = null,
  failNext = {},
  ended = new Set(),
  pageSize = 0,
  strictTrackingNumber = false,
  trackingUrlAllowed = null,
  enforceAdultSignature = false,
  recordRefusedSeparately = false,
  extraRoutes = null,
} = {}) {
  const writes = [];
  const calls = [];
  const events = [];
  const optOuts = [];
  const replays = new Map();
  const optOutReplays = new Map();
  const balances = new Map();
  const shipped = new Map();
  const orderMap = orders instanceof Map ? orders : new Map(Object.entries(orders));
  const contactMap = contacts instanceof Map ? contacts : new Map(Object.entries(contacts));
  const productMap = products instanceof Map ? products : new Map(products.map((p) => [p.handle, p]));
  const state = { assignments, orders: orderMap, contacts: contactMap, products: productMap, writes, calls, events, optOuts, balances, failNext, ended };

  const ok = (status, body) => ({ ok: true, status, body, requestId: `req_fake_${writes.length}` });
  const refuse = (status, body) => ({ ok: false, status, body, requestId: `req_fake_${writes.length}` });
  const bal = (sku, loc) => balances.get(`${sku}|${loc}`) ?? 0;

  async function call(method, path, { body, idempotencyKey, query } = {}) {
    calls.push({ method, path, body, idempotencyKey, query });

    const methodPathKey = `${method} ${path}`;
    if (failNext[methodPathKey] > 0) {
      failNext[methodPathKey]--;
      return refuse(503, { code: 'unavailable' });
    }
    if (failNext[path] > 0) {
      failNext[path]--;
      return refuse(503, { code: 'unavailable' });
    }
    if (idempotencyKey && replays.has(idempotencyKey)) return replays.get(idempotencyKey);
    const remember = (res) => {
      if (idempotencyKey && res.ok) replays.set(idempotencyKey, res);
      return res;
    };

    if (typeof extraRoutes === 'function') {
      const handled = await extraRoutes(
        { method, path, body, idempotencyKey, query },
        { state, ok, refuse, remember, writes, calls, events, balances, bal },
      );
      if (handled !== undefined) return handled;
    }

    if (method === 'GET' && path === '/fulfillment/carriers') {
      const list = carriers.map((c) => ({ ...c, trackingHosts: [...c.trackingHosts] }));
      return ok(200, {
        carriers: list,
        allowedCarriers: list.filter((c) => c.pactEligible).map((c) => c.code),
        pactEnabled: true,
        adultSignatureRequired: true,
      });
    }

    if (method === 'GET' && path === '/fulfillment/assignments') {
      if (pageSize > 0) {
        const start = Number(query?.cursor ?? 0);
        const page = state.assignments.slice(start, start + pageSize);
        const nextCursor = start + pageSize < state.assignments.length ? String(start + pageSize) : undefined;
        return ok(200, { assignments: page, ...(nextCursor ? { nextCursor } : {}) });
      }
      return ok(200, { assignments: state.assignments });
    }

    if (method === 'GET' && path.includes('shipment-evidence')) {
      return refuse(405, { code: 'method_not_allowed' });
    }

    if (method === 'GET' && path === '/catalog/products') {
      const limit = Number(query?.limit ?? 24);
      if (!(limit >= 1 && limit <= 100)) return refuse(400, { code: 'malformed' });
      const all = [...productMap.values()].sort((a, b) => (a.handle < b.handle ? -1 : 1));
      const rest = all.filter((p) => !query?.cursor || p.handle > query.cursor);
      const page = rest.slice(0, limit);
      return ok(200, { products: page, page: 1, pageSize: limit, total: all.length, nextCursor: rest.length > limit ? page.at(-1).handle : null });
    }
    const productMatch = /^\/catalog\/products\/([^/]+)$/.exec(path);
    if (method === 'GET' && productMatch) {
      const product = productMap.get(decodeURIComponent(productMatch[1]));
      return product ? ok(200, product) : refuse(404, { code: 'not_found' });
    }

    const orderPath = /^\/orders\/([^/]+)$/.exec(path);
    if (method === 'GET' && orderPath) {
      const orderId = decodeURIComponent(orderPath[1]);
      if (orderMap.has(orderId)) {
        const stored = orderMap.get(orderId);
        return ok(200, stored && typeof stored === 'object' && !Object.hasOwn(stored, 'id') ? { id: orderId, ...stored } : stored);
      }
      const matched = state.assignments.find((a) => a.orderId === orderId);
      if (!matched) return refuse(404, { code: 'not_found' });
      const lineItems = (matched.lines ?? matched.lineItems ?? []).map(({ sku, quantity }) => contractOrderLineItem({ sku, quantity }));
      return ok(200, contractOrder({
        id: orderId,
        orderNumber: undefined,
        displayOrderNumber: matched.displayOrderNumber,
        subtotal: undefined,
        shipping: undefined,
        tax: undefined,
        shippingLabel: undefined,
        total: undefined,
        lineItems,
      }));
    }

    const rec = /^\/fulfillment\/orders\/([^/]+)\/recipient$/.exec(path);
    if (method === 'GET' && rec) {
      const orderId = decodeURIComponent(rec[1]);
      if (ended.has(orderId)) return refuse(404, { code: 'not-assigned' });
      return ok(200, { orderId, ...recipient });
    }

    const ev = /^\/fulfillment\/orders\/([^/]+)\/shipment-evidence$/.exec(path);
    if (method === 'POST' && ev) {
      writes.push({ kind: body.kind, path, body, idempotencyKey });
      if (body.kind === 'label-voided') return remember(ok(200, { label: 'none', purchaseId: `${body.purchaseId}-2` }));
      return remember(ok(200, {
        label: body.kind === 'label-outcome' ? 'purchased' : undefined,
        handoff: body.kind === 'handoff' ? 'handed_off' : undefined,
      }));
    }

    const sh = /^\/fulfillment\/assignments\/([^/]+)\/(shipments|exceptions)$/.exec(path);
    if (method === 'POST' && sh) {
      const assignmentId = decodeURIComponent(sh[1]);
      if (ended.has(assignmentId)) return refuse(409, { code: 'assignment-ended' });
      if (sh[2] === 'shipments') {
        const refusedKind = recordRefusedSeparately ? 'shipments-refused' : 'shipments';
        if (strictTrackingNumber && !TRACKING_NUMBER_RE.test(body.trackingNumber ?? '')) {
          return refuse(400, { code: 'malformed' });
        }
        if (typeof trackingUrlAllowed === 'function' && body.trackingUrl !== undefined && !trackingUrlAllowed(body.carrier, body.trackingUrl)) {
          writes.push({ kind: refusedKind, path, body, idempotencyKey });
          return refuse(400, { code: 'malformed', field: 'trackingUrl' });
        }
        const matched = state.assignments.find((a) => a.assignmentId === assignmentId);
        if (matched && Array.isArray(matched.allowedCarriers) && !matched.allowedCarriers.includes(body.carrier)) {
          writes.push({ kind: refusedKind, path, body, idempotencyKey });
          return refuse(409, { code: 'carrier-prohibited' });
        }
        if (enforceAdultSignature && matched?.adultSignatureRequired && body.adultSignature !== 'accepted') {
          writes.push({ kind: refusedKind, path, body, idempotencyKey });
          return refuse(409, { code: 'adult-signature' });
        }
        if (!matched && body.carrier === 'USPS') {
          writes.push({ kind: refusedKind, path, body, idempotencyKey });
          return refuse(409, { code: 'carrier-prohibited' });
        }
      }
      writes.push({ kind: sh[2], path, body, idempotencyKey });
      if (sh[2] === 'shipments' && body.carrier === 'USPS') return refuse(409, { code: 'carrier-prohibited' });
      if (sh[2] === 'shipments' && Array.isArray(body.lines)) {
        for (const l of body.lines) {
          const k = `${assignmentId}|${l.sku}`;
          shipped.set(k, (shipped.get(k) ?? 0) + l.quantity);
        }
      }
      return remember(ok(201, { complete: false }));
    }

    const loc = /^\/inventory\/locations\/([^/]+)$/.exec(path);
    if (method === 'PUT' && loc) {
      writes.push({ kind: 'location', path, body });
      return ok(200, { locationId: decodeURIComponent(loc[1]), ...body, updatedAt: new Date().toISOString() });
    }
    if (method === 'POST' && path === '/inventory/movements') {
      const index = body.items.findIndex((i) => catalogSkus && !catalogSkus.includes(i.sku));
      if (index >= 0) return refuse(422, { code: 'unknown-sku', field: 'sku', index });
      writes.push({ kind: 'movements', body, idempotencyKey });
      for (const i of body.items) balances.set(`${i.sku}|${i.locationId}`, bal(i.sku, i.locationId) + i.quantityDelta);
      return remember(ok(201, {
        receiptId: `rcpt_${writes.length}`,
        asOf: new Date().toISOString(),
        items: body.items.map((i) => ({ ...i, balance: bal(i.sku, i.locationId) })),
      }));
    }
    if (method === 'PUT' && path === '/inventory/levels') {
      writes.push({ kind: 'levels', body, idempotencyKey });
      const items = body.items.map((i) => {
        const quantityDelta = i.onHand - bal(i.sku, i.locationId);
        balances.set(`${i.sku}|${i.locationId}`, i.onHand);
        return { ...i, quantityDelta, balance: i.onHand };
      });
      return remember(ok(200, { receiptId: `rcpt_${writes.length}`, asOf: new Date().toISOString(), items }));
    }
    if (method === 'GET' && path === '/reports') {
      return ok(200, {
        reports: [{
          id: 'sales-velocity',
          generatedAt: new Date().toISOString(),
          window: { days: query?.windowDays ?? 30, from: '2026-10-22T00:00:00Z', to: '2026-11-21T00:00:00Z' },
          skus: [{ sku: 'SKU-A', soldUnits: 6, unsoldUnits: 30, velocityPerDay: 0.2, daysOfCover: 150 }],
        }],
      });
    }

    const contactMatch = /^\/customers\/([^/]+)\/marketing-contact$/.exec(path);
    if (method === 'GET' && contactMatch) {
      const hash = decodeURIComponent(contactMatch[1]);
      const entry = contactMap.get(hash);
      if (!entry) return refuse(404, { code: 'not_found' });
      if (entry.notOptedIn) return refuse(403, { code: 'customer_not_opted_in' });
      if (entry.consentRequired) return refuse(403, { code: 'consent_required' });
      return ok(200, { customerHash: hash, ...entry });
    }
    const consentMatch = /^\/customers\/([^/]+)\/consent$/.exec(path);
    if (method === 'GET' && consentMatch) {
      const hash = decodeURIComponent(consentMatch[1]);
      const entry = contactMap.get(hash);
      if (!entry) return refuse(404, { code: 'not_found' });
      return ok(200, {
        customerHash: hash,
        emailConsent: entry.emailConsent ?? (entry.notOptedIn ? 'none' : 'subscribed'),
        smsConsent: entry.smsConsent ?? 'none',
      });
    }
    const optOutMatch = /^\/customers\/([^/]+)\/marketing-opt-out$/.exec(path);
    if (method === 'POST' && optOutMatch) {
      const hash = decodeURIComponent(optOutMatch[1]);
      if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 128) {
        return refuse(400, { code: 'malformed' });
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return refuse(400, { code: 'malformed' });
      }
      const keys = Object.keys(body).sort().join(',');
      if (keys !== 'channel,occurredAt,reason') {
        return refuse(400, { code: 'malformed' });
      }
      if (!OPT_OUT_CHANNELS.has(body.channel) || !OPT_OUT_REASONS.has(body.reason) || !RFC3339_RE.test(body.occurredAt)) {
        return refuse(400, { code: 'malformed' });
      }
      const canonical = JSON.stringify({ hash, body });
      if (optOutReplays.has(idempotencyKey)) {
        const prior = optOutReplays.get(idempotencyKey);
        if (prior.canonical !== canonical) return refuse(409, { code: 'idempotency_conflict' });
        return prior.response;
      }
      optOuts.push({ customerHash: hash, body, idempotencyKey });
      writes.push({ kind: 'marketing-opt-out', path, body, idempotencyKey });
      const response = ok(200, {
        customerHash: hash,
        emailConsent: 'unsubscribed',
        smsConsent: 'none',
        updatedAt: body.occurredAt,
      });
      optOutReplays.set(idempotencyKey, { canonical, response });
      return response;
    }

    return refuse(404, { code: 'not_found' });
  }

  return {
    call,
    ...state,
    count: (kind) => writes.filter((w) => w.kind === kind).length,
    ofKind: (kind) => writes.filter((w) => w.kind === kind),
  };
}

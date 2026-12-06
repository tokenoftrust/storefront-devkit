// Offline Storefront Private Apps gateway for the endpoints the bridge uses:
// GET /orders/{id}, GET/PUT /inventory/locations, PUT /inventory/levels (closed body, atomic batch).
import { createHash } from 'node:crypto';

export const SF_BASE = 'https://storefront.example.com';
const LOCATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export function createSimulatedStorefront() {
  const locations = new Map();
  const catalog = new Set();
  const orders = new Map();
  const ledger = new Map();
  const asOfByKey = new Map();
  const receipts = new Map();
  const requests = [];

  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

  return {
    requests,
    ledger,
    declareLocation(locationId, { name = locationId, kind = 'warehouse', isFulfillable = true, status = 'active' } = {}) {
      locations.set(locationId, { locationId, name, kind, isFulfillable, status, updatedAt: '2026-12-06T00:00:00.000Z' });
    },
    seedSku: (sku) => catalog.add(sku),
    /** A write from ANOTHER source: sets the balance and its as-of time without going through the bridge. */
    foreignWrite(sku, locationId, balance, asOf) {
      ledger.set(`${sku}:${locationId}`, balance);
      asOfByKey.set(`${sku}:${locationId}`, asOf);
    },
    seedOrder: (order) => orders.set(order.id, order),
    levelWrites: () => requests.filter((r) => r.method === 'PUT' && r.path === '/inventory/levels'),

    async fetchImpl(input, init = {}) {
      const url = new URL(input);
      const method = (init.method ?? 'GET').toUpperCase();
      const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      const path = url.pathname.replace(/^(?:\/[^/]+)?\/api\/apps\/v1/, '');
      requests.push({ method, path, headers, rawBody: init.body });

      const order = /^\/orders\/([^/]+)$/.exec(path);
      if (method === 'GET' && order) {
        const found = orders.get(decodeURIComponent(order[1]));
        return found ? json(200, found) : json(404, { code: 'not_found', error: 'not found' });
      }
      if (method === 'GET' && path === '/inventory/locations') return json(200, { items: [...locations.values()] });

      if (method === 'GET' && path === '/inventory') {
        // Whole catalog in sku ASC order, `mirror` only where the ledger has a row at `locationId`.
        const locationId = url.searchParams.get('locationId') ?? 'unspecified';
        const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 50));
        const start = Number(url.searchParams.get('cursor') ?? 0);
        const skus = [...catalog].sort();
        const page = skus.slice(start, start + limit).map((sku) => {
          const balance = ledger.get(`${sku}:${locationId}`);
          return { sku, available: false, ...(balance === undefined ? {} : { mirror: { locationId, balance, asOf: asOfByKey.get(`${sku}:${locationId}`) ?? '2026-12-06T00:00:00.000Z' } }) };
        });
        const next = start + limit < skus.length ? String(start + limit) : undefined;
        return json(200, { items: page, pageSize: limit, total: skus.length, ...(next ? { nextCursor: next } : {}) });
      }

      const loc = /^\/inventory\/locations\/([^/]+)$/.exec(path);
      if (method === 'PUT' && loc) {
        const locationId = decodeURIComponent(loc[1]);
        const body = JSON.parse(init.body);
        locations.set(locationId, { locationId, name: body.name, kind: body.kind, isFulfillable: body.isFulfillable ?? true, status: body.status ?? 'active', updatedAt: '2026-12-06T00:00:00.000Z' });
        return json(200, locations.get(locationId));
      }

      if (method === 'PUT' && path === '/inventory/levels') {
        const key = headers['idempotency-key'];
        if (!key) return json(400, { code: 'malformed', error: 'Idempotency-Key required' });
        const body = JSON.parse(init.body);
        const allowed = ['sku', 'locationId', 'onHand', 'observedAt'];
        if (Object.keys(body).join() !== 'items' || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 250) return json(400, { code: 'malformed', error: 'bad body' });
        for (const [index, item] of body.items.entries()) {
          if (Object.keys(item).some((k) => !allowed.includes(k)) || !Number.isSafeInteger(item.onHand) || item.onHand < 0 || !LOCATION_ID.test(item.locationId)) return json(400, { code: 'malformed', error: 'bad item', index });
        }
        const bodyHash = createHash('sha256').update(init.body).digest('hex');
        const seen = receipts.get(key);
        if (seen) return seen.bodyHash === bodyHash ? json(200, seen.response) : json(409, { code: 'idempotency-conflict', error: 'conflict' });
        for (const [index, item] of body.items.entries()) {
          const where = locations.get(item.locationId);
          if (!where || where.status !== 'active') return json(422, { code: 'unknown-location', error: 'unknown location', index });
          if (!catalog.has(item.sku)) return json(422, { code: 'unknown-sku', error: 'unknown sku', index });
        }
        const items = body.items.map((item) => {
          const k = `${item.sku}:${item.locationId}`;
          const before = ledger.get(k) ?? 0;
          ledger.set(k, item.onHand);
          asOfByKey.set(k, item.observedAt); // the mirror is as of the write's observation, like the real contract
          return { ...item, quantityDelta: item.onHand - before, balance: item.onHand };
        });
        const response = { receiptId: `rcpt_${receipts.size + 1}`, asOf: '2026-12-06T00:00:00.000Z', items };
        receipts.set(key, { bodyHash, response });
        return json(200, response);
      }
      return json(404, { code: 'not_found', error: 'not found' });
    },
  };
}

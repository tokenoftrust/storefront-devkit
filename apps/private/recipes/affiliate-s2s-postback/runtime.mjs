import { request } from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ApiClient, WebhookReceiver, deriveIdempotencyKey } from './vendor/connector-kit/index.js';

export { deriveIdempotencyKey };
export function ensure(condition) { if (!condition) throw new Error('contract_or_policy_refused'); }
// RFC 3339 timestamp subset: explicit timezone, valid calendar date and
// ordinary seconds (leap-second instants are refused, never normalized).
export function timestamp(value) {
  ensure(typeof value === 'string');
  const match = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(value);
  ensure(match);
  const [, year, month, day, hour, minute, second, , offsetHour, offsetMinute] = match;
  const y = Number(year); const m = Number(month);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  ensure(m >= 1 && m <= 12 && Number(day) >= 1 && Number(day) <= days[m - 1]);
  ensure(Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59);
  ensure(offsetHour === undefined || (Number(offsetHour) <= 23 && Number(offsetMinute) <= 59));
  const instant = Date.parse(value); ensure(Number.isFinite(instant)); return instant;
}
export function segment(value) {
  ensure(typeof value === 'string' && /^[A-Za-z0-9_:-][A-Za-z0-9._:-]{0,255}$/.test(value));
  return encodeURIComponent(value);
}
export function destination(value) {
  const u = new URL(value);
  ensure(u.protocol === 'https:' && !u.username && !u.password && !u.hash && !u.port);
  ensure(!isIP(u.hostname) && /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(u.hostname));
  ensure(!/(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid)$/.test(u.hostname));
  return u;
}
// Conservative IPv4-only egress. Deny private, loopback, link-local, CGNAT,
// multicast, documentation, benchmark and reserved ranges; IPv6 fails closed.
export function publicAddress(address) {
  if (isIP(address) !== 4) return false;
  const [a,b,c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}
// The checked address is passed into the socket lookup. No second DNS lookup
// can rebind this request. TLS still verifies the configured hostname.
async function wire(url, init, address) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: init.method ?? 'GET', headers: init.headers, signal: init.signal,
      agent: false, lookup: (_host, options, cb) => options.all
        ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4) }, (res) => {
      const chunks = []; let size = 0;
      res.on('data', chunk => { size += chunk.length; if (size > 52428800) res.destroy(new Error('response_too_large')); else chunks.push(chunk); });
      res.on('error', () => reject(new Error('transport_failed')));
      res.on('end', () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
    });
    req.setTimeout(15000, () => req.destroy(new Error('transport_timeout')));
    req.on('error', () => reject(new Error('transport_failed')));
    req.end(init.body);
  });
}
export function pinnedFetch({ origins, resolve = host => lookup(host, { all: true }), transport = wire }) {
  const allowed = new Set(origins.map(value => destination(value).origin));
  return async (value, init = {}) => {
    const u = destination(value); ensure(allowed.has(u.origin));
    const addresses = await resolve(u.hostname);
    ensure(addresses.length > 0 && addresses.every(item => publicAddress(item.address)));
    const res = await transport(u.toString(), { ...init, redirect: 'error' }, addresses[0].address);
    ensure(res.status < 300 || res.status >= 400);
    return res;
  };
}
export function runtime(config, onEvent) {
  // Mandatory adapter: a deployment must consciously supply durable atomic
  // claim/release storage. Only the offline demo supplies MemorySeenEventStore.
  ensure(config.seenEvents && config.tenant && config.appInstallId);
  const store = destination(config.storeOrigin); ensure(store.pathname === '/' && !store.search);
  const target = destination(config.target); ensure(!target.search);
  const fetch = pinnedFetch({ origins: [store.origin, target.origin, ...(config.downloadOrigins ?? [])],
    resolve: config.resolve, transport: config.transport });
  const api = new ApiClient({ origin: store.origin, auth: config.auth, fetch,
    retry: { maxAttempts: 1 } });
  const receiver = new WebhookReceiver({ endpoint: config.endpoint, keys: config.keys,
    tenant: config.tenant, appInstallId: config.appInstallId, seenEvents: config.seenEvents, now: config.now });
  async function post(body, key) {
    const res = await fetch(target.toString(), { method: 'POST', headers: {
      'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) });
    ensure(res.ok); return res;
  }
  return { api, fetch, post, receive: async delivery => {
    try {
      const { status, body } = await receiver.receive(delivery, event => onEvent(event, { api, fetch, post }));
      return { status, body }; // Never expose the kit's caught error/cause or API body.
    } catch { return { status: 503, body: { accepted: false, code: 'unavailable' } }; }
  } };
}

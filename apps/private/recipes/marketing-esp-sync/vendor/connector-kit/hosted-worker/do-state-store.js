// Durable Object SQLite StateStore + seen-events replay guard + FIFO queue.
// Zero Node built-in imports: runs natively on Cloudflare Durable Objects
// (`ctx.storage.sql`) and in Node unit tests via an in-memory SQL adapter.
//
// Holds connector progress and non-secret install metadata ONLY. Never stores
// recipient PII, OAuth tokens, or provider credentials.

const inflightByStore = new WeakMap();

function inflightFor(store) {
  let set = inflightByStore.get(store);
  if (!set) {
    set = new Set();
    inflightByStore.set(store, set);
  }
  return set;
}

/**
 * Create a strict FIFO promise queue so state-mutating DO operations execute
 * sequentially in arrival order without racing.
 */
export function createFifoQueue() {
  let tail = Promise.resolve();
  return function enqueue(fn) {
    const run = tail.then(fn, fn);
    tail = run.catch(() => {});
    return run;
  };
}

/**
 * Wrap Cloudflare Durable Object `ctx.storage.sql` as a StateStore:
 *   get(key) / set(key, value) / claim(key, expiresAtMs, nowMs?) / delete(key) / entries(prefix?)
 */
export function createDoStateStore(sql, { now = () => Date.now() } = {}) {
  sql.exec(
    `CREATE TABLE IF NOT EXISTS state (
       k TEXT PRIMARY KEY,
       v TEXT NOT NULL,
       updated_at TEXT NOT NULL
     )`,
  );

  return {
    backend: 'durable-object-sqlite',
    async get(key) {
      const rows = sql.exec('SELECT v FROM state WHERE k = ?', key).toArray();
      if (!rows.length) return undefined;
      return JSON.parse(String(rows[0].v));
    },
    async set(key, value) {
      sql.exec(
        `INSERT INTO state (k, v, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at`,
        key,
        JSON.stringify(value),
        new Date(now()).toISOString(),
      );
    },
    async claim(key, expiresAtMs, nowMs = now()) {
      sql.exec('DELETE FROM state WHERE k = ? AND CAST(v AS INTEGER) <= ?', key, nowMs);
      const existing = sql.exec('SELECT 1 AS hit FROM state WHERE k = ?', key).toArray();
      if (existing.length > 0) return false;
      sql.exec(
        'INSERT OR IGNORE INTO state (k, v, updated_at) VALUES (?, ?, ?)',
        key,
        JSON.stringify(expiresAtMs),
        new Date(nowMs).toISOString(),
      );
      return true;
    },
    async delete(key) {
      sql.exec('DELETE FROM state WHERE k = ?', key);
    },
    async entries(prefix = '') {
      const rows = sql
        .exec('SELECT k, v FROM state WHERE k >= ? AND k < ? ORDER BY k', prefix, `${prefix}\uffff`)
        .toArray();
      return rows.map((r) => [String(r.k), JSON.parse(String(r.v))]);
    },
  };
}

/**
 * Webhook replay / deduplication store backed by any StateStore (zero node:fs).
 */
export function createSeenEventsStore(store, { now = () => Date.now() } = {}) {
  const inFlight = inflightFor(store);
  return {
    async claim(key, ttlSeconds) {
      const seenKey = `seen:${key}`;
      if (inFlight.has(seenKey)) return false;
      inFlight.add(seenKey);
      try {
        const nowMs = now();
        const expiresAt = nowMs + ttlSeconds * 1000;
        if (typeof store.claim === 'function') {
          return await store.claim(seenKey, expiresAt, nowMs);
        }
        const existing = await store.get(seenKey);
        if (existing !== undefined && existing > nowMs) return false;
        await store.set(seenKey, expiresAt);
        return true;
      } finally {
        inFlight.delete(seenKey);
      }
    },
    async release(key) {
      await store.delete(`seen:${key}`);
    },
  };
}

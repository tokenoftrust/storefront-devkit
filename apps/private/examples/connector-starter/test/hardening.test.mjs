// Security regression checks use only in-memory fetch doubles and synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { log, logError } from '../core/log.mjs';
import { createMemoryStateStore } from '../core/state.mjs';
import { PROVIDER_TO_STOREFRONT, createLabelStation, providerClient as labelClient } from '../apps/label-station/connector.mjs';
import { createDropship, providerClient as dropshipClient } from '../apps/dropship/connector.mjs';
import { REASONS, createInventorySync, providerClient as inventoryClient } from '../apps/inventory-sync/connector.mjs';

const clients = { label: labelClient, dropship: dropshipClient, inventory: inventoryClient };
const inheritedKeys = ['constructor', '__proto__', 'toString'];
const quiet = () => {};

for (const [name, createClient] of Object.entries(clients)) {
  test(`${name}: provider requests disable redirect following and preserve successful responses`, async (t) => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push({ url, init });
      return Response.json({ accepted: true });
    });
    const result = await createClient('https://provider.example', 'Basic synthetic')('POST', '/fixture', { quantity: 1 });
    assert.deepEqual(result, { accepted: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.redirect, 'manual');
  });

  test(`${name}: every 3xx fails closed before reading the provider response body`, async (t) => {
    let reads = 0;
    let status;
    t.mock.method(globalThis, 'fetch', async () => ({
      status, ok: false,
      json: async () => { reads++; return { Message: 'REMOTE_PRIVATE_PROSE', error: 'REMOTE_PRIVATE_PROSE' }; },
    }));
    const client = createClient('https://provider.example');
    for (status = 300; status < 400; status++) {
      await assert.rejects(client('POST', '/fixture', {}), (err) => err.code === 'provider_redirect' && err.status === status);
    }
    assert.equal(reads, 0, 'redirect responses must never be parsed');
  });

  test(`${name}: failed provider responses never enter exception prose`, async (t) => {
    let status;
    t.mock.method(globalThis, 'fetch', async () => Response.json({ Message: 'REMOTE_PRIVATE_PROSE', error: 'REMOTE_PRIVATE_PROSE' }, { status }));
    for (status of [409, 422]) {
      await assert.rejects(createClient('https://provider.example')('POST', '/fixture', {}), (err) => {
        assert.equal(err.code, 'provider_error');
        assert.equal(err.status, status);
        assert.equal(err.message, `provider request refused (${status})`);
        assert.doesNotMatch(err.message, /REMOTE_PRIVATE_PROSE/);
        return true;
      });
    }
  });
}

function capture(t, action) {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  action();
  return lines.map((line) => JSON.parse(line));
}

test('logger truncates deep objects and arrays instead of exposing unsanitized leaves', (t) => {
  let nested = { email: 'SYNTHETIC_PRIVATE_VALUE', token: 'SYNTHETIC_SECRET_VALUE' };
  for (let i = 0; i < 10; i++) nested = i % 2 ? { nested } : [nested];
  const records = capture(t, () => log('fixture', { nested, count: 1 }));
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE|SYNTHETIC_SECRET_VALUE/);
  assert.match(JSON.stringify(records), /\[truncated\]/);
  assert.equal(records[0].count, 1);
});

test('logger terminates safely on object and array cycles', (t) => {
  const cyclic = { email: 'SYNTHETIC_PRIVATE_VALUE' };
  cyclic.again = cyclic;
  const array = [cyclic];
  array.push(array);
  const records = capture(t, () => log('fixture', { cyclic, array }));
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE/);
  assert.equal(records.length, 1);
});

test('error logger retains structured diagnostics without message, cause or arbitrary prose', (t) => {
  const err = new Error('SYNTHETIC_PRIVATE_PROSE', { cause: new Error('SYNTHETIC_PRIVATE_CAUSE') });
  const records = capture(t, () => {
    logError('fixture', err);
    logError('fixture', Object.assign(err, { code: 'provider_error', status: 422, requestId: 'synthetic-request' }));
  });
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_PROSE|SYNTHETIC_PRIVATE_CAUSE/);
  assert.equal(records[1].error.code, 'provider_error');
  assert.equal(records[1].error.status, 422);
  assert.equal(records[1].error.requestId, 'synthetic-request');
});

test('logger redacts explicit PII keys regardless of case or nesting', (t) => {
  const records = capture(t, () => log('fixture', {
    identifier: 'SYNTHETIC_PRIVATE_VALUE',
    nested: [{ Identifier: 'SYNTHETIC_PRIVATE_VALUE', Email: 'SYNTHETIC_PRIVATE_VALUE', PHONE: 'SYNTHETIC_PRIVATE_VALUE', ShipTo: { city: 'SYNTHETIC_PRIVATE_VALUE' }, PostalCode: 'SYNTHETIC_PRIVATE_VALUE' }],
    count: 2,
  }));
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE/);
  assert.equal(records[0].identifier, '[redacted]');
  for (const value of Object.values(records[0].nested[0])) assert.equal(value, '[redacted]');
  assert.equal(records[0].count, 2);
});

test('error logger accepts only bounded machine codes, never remote prose or objects', (t) => {
  const records = capture(t, () => {
    for (const code of ['remote private prose', { detail: 'SYNTHETIC_PRIVATE_VALUE' }, 'x'.repeat(65), 'provider_error\n']) {
      logError('fixture', { code });
    }
    logError('fixture', { code: 'provider_error' });
    logError('fixture', new Error('SYNTHETIC_PRIVATE_VALUE'));
  });
  for (const record of records.slice(0, 4)) assert.equal(record.error.code, 'unexpected');
  assert.equal(records[4].error.code, 'provider_error');
  assert.equal(records[5].error.code, 'error');
});

test('logger redacts compound PII and credential keys while retaining diagnostic scalars', (t) => {
  const keys = ['customerEmail', 'emailAddress', 'phoneNumber', 'userIdentifier', 'recipientName', 'shipToAddress', 'ship_to', 'e-mail', 'postal_code', 'privateKey', 'private_key', 'Cookie', 'bearer', 'api-key', 'credential'];
  const fields = Object.fromEntries(keys.map((key) => [key, 'SYNTHETIC_PRIVATE_VALUE']));
  const records = capture(t, () => log('fixture', { nested: [fields], status: 422, count: 2, code: 'provider_error' }));
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE/);
  for (const value of Object.values(records[0].nested[0])) assert.match(value, /^\[(redacted|secret)\]$/);
  assert.equal(records[0].status, 422);
  assert.equal(records[0].count, 2);
  assert.equal(records[0].code, 'provider_error');
});

test('logger redacts name suffixes and address, birth, network and credential key families', (t) => {
  const keys = ['firstName', 'lastName', 'fullName', 'customerName', 'contactName', 'displayName', 'given_name', 'family_name', 'DISPLAY-NAME', 'zip', 'zipCode', 'street', 'dob', 'dateOfBirth', 'ip', 'ipAddress', 'IP_ADDRESS', 'sessionId', 'session_id', 'SESSION-ID', 'accessKey', 'access_key', 'ACCESS-KEY'];
  const fields = Object.fromEntries(keys.map((key) => [key, 'SYNTHETIC_PRIVATE_VALUE']));
  const records = capture(t, () => log('fixture', { nested: [fields], status: 422, count: 2, code: 'provider_error' }));
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE/);
  for (const key of keys) assert.match(records[0].nested[0][key], /^\[(redacted|secret)\]$/, `unsafe key: ${key}`);
  assert.equal(records[0].status, 422);
  assert.equal(records[0].count, 2);
  assert.equal(records[0].code, 'provider_error');
});

test('logger never invokes serialization hooks, getters or array overrides', (t) => {
  let callbacks = 0;
  const unsafe = () => { callbacks++; return 'SYNTHETIC_PRIVATE_VALUE'; };
  const ownHook = { count: 1, toJSON: unsafe, fn: unsafe };
  const inheritedHook = Object.assign(Object.create({ toJSON: unsafe }), { count: 2 });
  const getter = Object.defineProperty({ count: 3 }, 'value', { enumerable: true, get: unsafe });
  const getterHook = Object.defineProperty({ count: 4 }, 'toJSON', { enumerable: true, get: unsafe });
  const array = [ownHook, inheritedHook, getter, getterHook, unsafe];
  array.map = unsafe;
  array.toJSON = unsafe;
  const records = capture(t, () => {
    log('fixture', { ownHook, inheritedHook, getter, getterHook, array, fn: unsafe });
    logError('fixture', Object.assign(new Error('synthetic'), { code: 'provider_error' }), getter);
  });
  assert.equal(callbacks, 0, 'logging must not execute data callbacks');
  assert.doesNotMatch(JSON.stringify(records), /SYNTHETIC_PRIVATE_VALUE/);
  assert.equal(records[0].ownHook.count, 1);
  assert.equal(records[0].inheritedHook.count, 2);
  assert.equal(records[0].getter.count, 3);
  assert.equal(Object.hasOwn(records[0], 'fn'), false);
});

test('logger reads error diagnostics without invoking accessor hooks', (t) => {
  let callbacks = 0;
  const err = {};
  for (const key of ['code', 'status', 'requestId']) Object.defineProperty(err, key, {
    get() { callbacks++; return 'SYNTHETIC_PRIVATE_VALUE'; },
  });
  const records = capture(t, () => logError('fixture', err));
  assert.equal(callbacks, 0, 'diagnostic accessors must not run');
  assert.equal(records[0].error.code, 'error');
});

test('provider and reason allowlists contain no inherited entries', () => {
  for (const mapping of [PROVIDER_TO_STOREFRONT, REASONS]) {
    assert.equal(Object.getPrototypeOf(mapping), null);
    for (const key of inheritedKeys) assert.equal(mapping[key], undefined);
  }
  assert.equal(PROVIDER_TO_STOREFRONT.ups, 'UPS');
  assert.equal(REASONS.RECEIVE, 'received');
});

test('connector webhook handler allowlists contain no inherited entries', () => {
  for (const create of [createLabelStation, createDropship, createInventorySync]) {
    const { handlers } = create({ tot: {}, provider: quiet, store: createMemoryStateStore(), log: quiet });
    for (const key of inheritedKeys) assert.equal(handlers[key], undefined);
  }
});

test('dropship state allowlist never sends an inherited provider action', async () => {
  const store = createMemoryStateStore();
  const calls = [];
  const connector = createDropship({ tot: {}, provider: async (...args) => calls.push(args), store, log: quiet });
  for (const state of inheritedKeys) {
    await store.set('assign:synthetic', { poId: 'synthetic', state: 'active', eventVersion: 1 });
    await connector.onAssignmentUpdated({ assignmentId: 'synthetic', state, eventVersion: 2 });
  }
  assert.deepEqual(calls, []);
});

test('dropship tracking allowlist omits unknown inherited carrier keys', async () => {
  const writes = [];
  const connector = createDropship({
    tot: { call: async (_method, _path, options) => { writes.push(options.body); return { ok: true }; } },
    provider: async () => ({ shipments: inheritedKeys.map((carrier, i) => ({ id: i, carrier, tracking_number: 'synthetic', items: [] })), backorders: [] }),
    store: createMemoryStateStore(), log: quiet,
  });
  await connector.syncPurchaseOrder('synthetic', { poId: 'synthetic', state: 'active', reported: [] });
  assert.equal(writes.length, inheritedKeys.length);
  for (const write of writes) assert.equal(Object.hasOwn(write, 'trackingUrl'), false);
});

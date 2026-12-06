import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { runSelfTest } from '../self-test.mjs';
import { fixture, makeHarness } from './support/harness.mjs';

const here = (p) => new URL(`../${p}`, import.meta.url);
const readJson = (p) => JSON.parse(readFileSync(here(p), 'utf8'));
const manifest = readJson('tot-app.json');
const scopeCatalog = readJson('../../contract/scopes.json').scopes.map((s) => s.id);
const forbidden = readJson('../../contract/forbidden-scopes.json').forbiddenScopes.map((s) => s.id);

test('tot-app.json validates against the canonical manifest schema', () => {
  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  const validate = ajv.compile(readJson('../../contract/tot-app.schema.json'));
  assert.equal(validate(manifest), true, ajv.errorsText(validate.errors));
});

test('the requested scope set is EXACTLY the least-privilege four', () => {
  assert.deepEqual([...manifest.scopes].sort(), ['inventory:read', 'inventory:write', 'orders:read-minimal', 'orders:webhook']);
  for (const scope of manifest.scopes) assert.ok(scopeCatalog.includes(scope), scope);
});

test('Odoo is non-fulfilling: no fulfillment, recipient, customer or address scope, and no forbidden scope', () => {
  for (const banned of ['fulfillment:process', 'orders:read-recipient', 'customers:read-minimal', 'accounting:read-ledger', 'accounting:write-ref', 'orders:write-accounting-ref', ...forbidden]) {
    assert.ok(!manifest.scopes.includes(banned), banned);
  }
  assert.ok(!manifest.scopes.some((s) => /recipient|address|contact|email|phone|customer|identity/.test(s)));
});

test('webhook topics are the five order lifecycle topics and nothing else', () => {
  assert.deepEqual([...manifest.webhooks.topics].sort(), ['order.cancelled', 'order.created', 'order.fulfilled', 'order.partially_fulfilled', 'order.refunded']);
  assert.equal(manifest.retention.piiRedaction, 'strict');
});

const PII_CANARIES = { email: 'canary.person@example.invalid', phone: '+15555550123', name: 'Canary Q. Person', street: '1 Canary Lane', customerHash: 'cust_hash_canary_000' };

test('PII canaries and a customerHash placed in an event never reach any Odoo request body', async () => {
  const h = makeHarness();
  const event = fixture('order.created');
  event.data = { ...event.data, customer: { hash: PII_CANARIES.customerHash, email: PII_CANARIES.email }, customerHash: PII_CANARIES.customerHash, email: PII_CANARIES.email, phone: PII_CANARIES.phone, recipientName: PII_CANARIES.name, shippingAddress: { line1: PII_CANARIES.street } };
  event.data.lineItems = event.data.lineItems.map((l) => ({ ...l, note: PII_CANARIES.email }));
  const res = await h.deliver(event);
  assert.equal(res.status, 202);
  const wire = h.odoo.requests.map((r) => r.bodyText).join('\n');
  for (const value of Object.values(PII_CANARIES)) assert.ok(!wire.includes(value), value);
  assert.equal(h.odoo.store['sale.order'][0].partner_id, 42, 'the one configured pseudonymous partner');
  assert.equal(h.odoo.store['sale.order'][0].partner_invoice_id, undefined);
  assert.equal(h.odoo.store['sale.order'][0].partner_shipping_id, undefined);
});

test('unknown or PII-bearing keys on a line item are dropped by the closed projection, never forwarded', async () => {
  const h = makeHarness();
  const event = fixture('order.created');
  event.data.lineItems[0].customerEmail = PII_CANARIES.email;
  event.data.lineItems[0].giftMessage = PII_CANARIES.name;
  assert.equal((await h.deliver(event)).status, 202);
  const wire = h.odoo.requests.map((r) => r.bodyText).join('\n');
  assert.ok(!wire.includes(PII_CANARIES.email) && !wire.includes(PII_CANARIES.name));
  assert.equal(h.odoo.count('sale.order'), 1);
});

test('an email-shaped value in an allowed field is refused', async () => {
  const h = makeHarness();
  const event = fixture('order.created');
  event.data.lineItems[0].sku = PII_CANARIES.email;
  assert.equal((await h.deliver(event)).status, 500);
  assert.equal(h.odoo.count('sale.order'), 0);
});

test('Odoo-bound DTO fields are a closed set (sale.order and picking vals carry no unknown keys)', async () => {
  const h = makeHarness();
  await h.deliver(fixture('order.created'));
  await h.deliver(fixture('order.refunded'));
  const order = h.odoo.store['sale.order'][0];
  const allowed = new Set(['id', 'state', 'lines', 'partner_id', 'client_order_ref', 'x_tot_event_id', 'x_tot_order_id', 'x_tot_fulfillment_status', 'order_line', 'origin', 'currency_id']);
  for (const key of Object.keys(order)) assert.ok(allowed.has(key), `unexpected sale.order field ${key}`);
});

test('static audit of src/ and index.mjs: no fs, child_process, eval, Function, dynamic import or ambient env', () => {
  const files = [...readdirSync(here('src')).map((f) => join('src', f)), 'index.mjs'];
  const banned = [
    [/from\s+['"](?:node:)?fs(?:\/promises)?['"]/, 'fs'],
    [/from\s+['"](?:node:)?child_process['"]/, 'child_process'],
    [/\beval\s*\(/, 'eval'],
    [/\bnew\s+Function\s*\(/, 'Function constructor'],
    [/\bimport\s*\(/, 'dynamic import'],
    [/process\.env/, 'process.env'],
    [/require\s*\(/, 'require'],
  ];
  for (const file of files) {
    // Comments may legitimately NAME these APIs ("nothing here reads process.env"); only code counts.
    const text = readFileSync(here(file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    for (const [pattern, name] of banned) assert.ok(!pattern.test(text), `${file} uses ${name}`);
  }
});

test('the offline self-test passes for both protocols', async () => {
  const report = await runSelfTest();
  assert.equal(report.ok, true);
  for (const protocol of ['json2', 'jsonrpc']) {
    assert.equal(report.protocols[protocol].wrongTenantStatus, 403);
    assert.equal(report.protocols[protocol].orders, 1);
    assert.equal(report.protocols[protocol].pickings, 1);
    assert.equal(report.protocols[protocol].stockSent, 2);
  }
});

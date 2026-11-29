// The error-code catalog (human md + machine json) must agree with each other, with the contract
// version, and with the refusal codes the kit itself emits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WEBHOOK_REFUSALS } from '../src/webhook.js';

const read = (p) => readFileSync(fileURLToPath(new URL(`../../../${p}`, import.meta.url)), 'utf8');
const catalog = JSON.parse(read('apps/private/contract/error-codes.json'));
const md = read('apps/private/error-codes.md');

test('catalog is for the synced contract version and sorted without duplicates', () => {
  assert.equal(catalog.schema, 'tot.private-apps.error-codes/1');
  assert.match(read('apps/private/contract/openapi.yaml'), new RegExp(`^  version: "${catalog.contractVersion.replace(/\./g, '\\.')}"`, 'm'));
  const codes = catalog.codes.map((e) => e.code);
  assert.deepEqual(codes, [...new Set(codes)].sort());
});

test('every entry has statuses, a cause and a remediation, and appears in the markdown', () => {
  for (const e of catalog.codes) {
    assert.ok(e.statuses.length > 0 && e.statuses.every((s) => [200, 400, 401, 403, 405, 409, 413, 429].includes(s)), e.code);
    assert.ok(e.cause.length > 10 && e.remediation.length > 10, e.code);
    assert.equal(typeof e.retryable, 'boolean', e.code);
    assert.ok(md.includes(`\`${e.code}\``), `${e.code} missing from error-codes.md`);
  }
});

test('the codes the contract calls out are catalogued', () => {
  const have = new Set(catalog.codes.map((e) => e.code));
  for (const code of ['stage_mismatch', 'scope_denied', 'invalid_client', 'tenant_mismatch', 'idempotency_conflict', 'consent_required', 'quota_exceeded']) {
    assert.ok(have.has(code), code);
  }
});

test('every webhook receiver refusal the kit emits is catalogued with its status', () => {
  for (const [code, status] of Object.entries(WEBHOOK_REFUSALS)) {
    const entry = catalog.codes.find((e) => e.code === code);
    assert.ok(entry, `${code} missing from catalog`);
    assert.ok(entry.statuses.includes(status), `${code} status ${status}`);
  }
});

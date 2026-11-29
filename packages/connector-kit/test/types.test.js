import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as kit from 'storefront-connector-kit';

test('the public declaration entry point names every public runtime export', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const types = pkg.exports['.'].types ?? pkg.types;
  assert.equal(types, './src/index.d.ts');
  const declarations = readFileSync(new URL(types, new URL('../', import.meta.url)), 'utf8');
  const valueExports = [...declarations.matchAll(/^export\s+(?:declare\s+)?(?:const|class|function)\s+(\w+)/gm)]
    .map(([, name]) => name);
  assert.deepEqual([...new Set(valueExports)].sort(), Object.keys(kit).sort());
});

const declarations = readFileSync(new URL('../src/index.d.ts', import.meta.url), 'utf8');
const contract = (name) => readFileSync(new URL(`../../../apps/private/contract/${name}`, import.meta.url), 'utf8');

test('declarations cover the 1.8.0 operations', () => {
  const operations = new Map();
  for (const [, id] of contract('openapi.yaml').matchAll(/^\s+operationId: (\w+)/gm)) operations.set(id, true);
  const added = [
    'getOrderAttributionContext', 'getOrderFinancialBreakdown', 'listAccountingEntries',
    'writeAccountingEntryExternalRef', 'listAccountingSettlements', 'getReport', 'createExport',
    'listExports', 'getExport', 'downloadExport', 'listAttributions', 'suspendAttributionCode',
    'readCustomerMarketingConsent', 'readCustomerMarketingContact', 'writeCustomerMarketingOptOut',
  ];
  const block = declarations.slice(declarations.indexOf('export interface PrivateAppsV18Operations'));
  for (const id of added) {
    assert.ok(operations.has(id), `${id} is in openapi.yaml`);
    assert.match(block, new RegExp(`^  ${id}: \\{`, 'm'), `${id} is declared`);
  }
});

test('declarations type every 1.8.0 webhook event named in asyncapi.yaml', () => {
  const asyncapi = contract('asyncapi.yaml');
  const typed = new Set([...declarations.matchAll(/^  '([a-z_.]+)': \w+;/gm)].map(([, name]) => name));
  for (const name of [
    'order.invoiced', 'order.refunded', 'order.disputed', 'invoice.settled', 'settlement.recorded',
    'checkout.abandoned', 'export.completed', 'export.failed', 'attribution.finalized',
    'customer.marketing_consent.updated',
  ]) {
    assert.ok(asyncapi.includes(`com.tokenoftrust.storefront.${name}`), `${name} is in asyncapi.yaml`);
    assert.ok(typed.has(name), `${name} is typed`);
  }
  assert.ok(!typed.has('order.settled'), 'the contract has invoice.settled, not order.settled');
  assert.ok(!asyncapi.includes('storefront.order.settled'));
});

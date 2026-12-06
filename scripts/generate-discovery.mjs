#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
if (process.argv.slice(2).some((arg) => arg !== '--check')) throw new Error('usage: node scripts/generate-discovery.mjs [--check]');
const manifestPath = join(root, 'manifest.json');
const llmsPath = join(root, 'llms.txt');
const manifest = readFileSync(manifestPath, 'utf8');
const llms = readFileSync(llmsPath, 'utf8');
const sync = JSON.parse(readFileSync(join(root, 'apps/private/contract/sync.json'), 'utf8'));
const exports = Object.keys(sync.files).filter((name) => name.startsWith('export-schemas/')).sort();
const recipes = [
  ['marketing-esp-sync', 'Marketing ESP consent sync', ['marketing', 'consent', 'esp']],
  ['accounting-gl-close', 'Accounting GL close', ['accounting', 'gl', 'finance']],
  ['affiliate-s2s-postback', 'Affiliate server-to-server postback', ['affiliate', 'attribution', 'postback']],
  ['bi-warehouse-export', 'BI warehouse export', ['exports', 'analytics', 'warehouse']],
];
const managed = [
  ...exports.map((file) => ({ id: `private-app-export-schema-${file.split('/')[1].replace('.schema.json', '').replaceAll('_', '-')}`, kind: 'schema', title: `${file.split('/')[1].replace('.schema.json', '').replaceAll('_', ' ')} export row schema`, path: `apps/private/contract/${file}`, contract: 'private-apps@1.8.1', tags: ['private-apps', 'exports', 'schema'] })),
  ...recipes.map(([slug, title, tags]) => ({ id: `private-app-recipe-${slug}`, kind: 'recipe', title, path: `apps/private/recipes/${slug}`, contract: 'private-apps@1.8.1', tags: ['private-apps', ...tags, 'recipe'], links: { readme: `apps/private/recipes/${slug}/README.md`, manifest: `apps/private/recipes/${slug}/tot-app.json` } })),
];
const managedIds = new Set(managed.map((asset) => asset.id));
const lines = manifest.split('\n').filter((line) => ![...managedIds].some((id) => line.includes(`"id":"${id}"`) || line.includes(`"id": "${id}"`)));
const contractLine = lines.findIndex((line) => /"id"\s*:\s*"private-apps-contract"/.test(line));
if (contractLine < 0) throw new Error('private-apps-contract asset missing');
const contractAsset = JSON.parse(lines[contractLine].trim().replace(/,$/, ''));
contractAsset.title = 'Private Apps — public contract corpus (v1.8.1)';
contractAsset.contract = 'private-apps@1.8.1';
contractAsset.links.syncMetadata = 'apps/private/contract/sync.json';
contractAsset.links.exportSchemas = 'apps/private/contract/export-schemas';
lines[contractLine] = `    ${JSON.stringify(contractAsset)},`;
const accountingLine = lines.findIndex((line) => /"id"\s*:\s*"private-app-recipe-accounting-erp-sync"/.test(line));
if (accountingLine >= 0) {
  const accountingAsset = JSON.parse(lines[accountingLine].trim().replace(/,$/, ''));
  delete accountingAsset.contract; // Historical recipe declares 1.7 in its own metadata; no current pin is inferred.
  lines[accountingLine] = `    ${JSON.stringify(accountingAsset)},`;
}
const hostingLine = lines.findIndex((line) => /"id"\s*:\s*"private-apps-hosting-guides"/.test(line));
if (hostingLine < 0) throw new Error('private-apps-hosting-guides asset missing');
lines.splice(hostingLine, 0, ...managed.map((asset) => `    ${JSON.stringify(asset)},`));
const outManifest = lines.join('\n');
const parsed = JSON.parse(outManifest);
const ids = parsed.assets.map((asset) => asset.id);
if (new Set(ids).size !== ids.length) throw new Error('duplicate discovery asset id');
const newApps = `- [apps/private/](./apps/private/): Canonical private-app contract (v1.8.1).\n  Machine contracts: [OpenAPI](./apps/private/contract/openapi.yaml),\n  [AsyncAPI](./apps/private/contract/asyncapi.yaml),\n  [scopes](./apps/private/contract/scopes.json),\n  [app manifest schema](./apps/private/contract/tot-app.schema.json), and\n  [sync hashes](./apps/private/contract/sync.json) (source ${sync.sourceSha}).\n  Export schemas:\n${exports.map((file) => `  - [${file.split('/')[1]}](./apps/private/contract/${file})`).join('\n')}\n  Existing guides and examples: [hosting](./apps/private/hosting/README.md),\n  [inventory fulfillment](./apps/private/examples/inventory-fulfillment-e2e/),\n  [inventory WMS](./apps/private/recipes/inventory-sync-wms/),\n  [fulfillment label station](./apps/private/recipes/fulfillment-label-station/),\n  [multi-supplier dropship](./apps/private/recipes/dropship-multi-supplier/),\n  [accounting ERP](./apps/private/recipes/accounting-erp-sync/),\n  [POS inventory sync](./apps/private/recipes/pos-inventory-sync/),\n  [Odoo ERP bridge](./apps/private/recipes/odoo-erp-bridge/), and\n  [fulfillment connector](./apps/private/samples/fulfillment-connector/).\n  New reference recipes:\n${recipes.map(([slug]) => `  - [${slug}](./apps/private/recipes/${slug}/)`).join('\n')}\n`;
const start = llms.indexOf('- [apps/private/](./apps/private/)');
const end = llms.indexOf('- [packages/connector-kit/]', start);
if (start < 0 || end < 0) throw new Error('apps discovery section missing');
const outLlms = llms.slice(0, start) + newApps + llms.slice(end);
const localPath = (value) => typeof value === 'string' && !/^[a-z]+:\/\//i.test(value) && !value.includes('*') && !value.includes(' ');
const assertPath = (value, label) => {
  if (!localPath(value)) return;
  const path = value.split('#')[0].replace(/^\.\//, '').replace(/\/$/, '');
  if (path && !existsSync(join(root, path))) throw new Error(`discovery path missing: ${label}: ${value}`);
};
for (const asset of parsed.assets) {
  assertPath(asset.path, asset.id);
  for (const [key, value] of Object.entries(asset.links ?? {})) assertPath(value, `${asset.id}.${key}`);
}
for (const match of outLlms.matchAll(/\]\(\.\/([^)]*)\)/g)) assertPath(match[1], 'llms.txt');
if (check) {
  if (outManifest !== manifest) throw new Error('manifest.json discovery drift');
  if (outLlms !== llms) throw new Error('llms.txt discovery drift');
  console.log(`discovery passed: ${exports.length} export schemas and ${recipes.length} recipes`);
} else {
  writeFileSync(manifestPath, outManifest);
  writeFileSync(llmsPath, outLlms);
  console.log(`generated discovery: ${exports.length} export schemas and ${recipes.length} recipes`);
}

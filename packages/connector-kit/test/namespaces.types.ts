import { ApiClient } from '../src/index.js';
import { createNamespaces, type ContractSchemas } from '../src/generated.js';

declare const api: ApiClient;
const ns = createNamespaces(api);
const product = await ns.catalog.getCatalogProduct({ path: { handle: 'sample' } });
const handle: string = product.body.handle;
void handle;
await ns.catalog.listCatalogProducts({ query: { limit: 20, updatedSince: '2026-01-01T00:00:00Z' } });
await ns.apps.getAppInstall();
await ns.exports.createExport({ body: { dataset: 'catalog_products', format: 'csv' }, idempotencyKey: 'sample-export-key' });
await ns.exports.getExport({ path: { exportId: 'export-sample' } });
await ns.attribution.suspendAttributionCode({ path: { code: 'sample-code' }, body: { reason: 'fraud_suspected' } });
await ns.commerce.getOrder({ path: { id: 'order-sample' } });
await ns.commerce.getReport({ path: { reportId: 'sales-velocity' }, query: { format: 'csv' } });
await ns.commerce.recordFulfillmentShipmentEvidence({ path: { orderId: 'order-sample' }, body: { kind: 'handoff', assignmentId: 'assignment-sample', purchaseId: 'purchase-sample', carrier: 'UPS' } });
await ns.commerce.recordInventoryMovement({ body: { sku: 'sample', quantityDelta: 2 } });
await ns.commerce.recordInventoryMovement({ body: { items: [{ sku: 'sample', quantityDelta: 2, reason: 'adjustment' }] } });
// @ts-expect-error Closed oneOf branches cannot combine single and batch movement properties.
await ns.commerce.recordInventoryMovement({ body: { sku: 'sample', quantityDelta: 2, items: [{ sku: 'sample', quantityDelta: 2, reason: 'adjustment' }] } });

// @ts-expect-error A detail operation requires its path arguments.
await ns.catalog.getCatalogProduct();
// @ts-expect-error Path arguments have contract names.
await ns.catalog.getCatalogProduct({ path: { id: 'sample' } });
// @ts-expect-error Required body cannot be omitted.
await ns.exports.createExport({});
// @ts-expect-error Dataset is a closed contract enum.
await ns.exports.createExport({ body: { dataset: 'arbitrary', format: 'csv' } });
// @ts-expect-error Query arguments are typed.
await ns.catalog.listCatalogProducts({ query: { limit: '20' } });
// @ts-expect-error Unknown query fields are rejected.
await ns.catalog.listCatalogProducts({ query: { arbitrary: true } });
// @ts-expect-error HTTP routes cannot be overridden.
await ns.apps.getAppInstall({ path: '/admin/install' });
// @ts-expect-error Read operations cannot accept write options.
await ns.apps.getAppInstall({ idempotencyKey: 'sample-key' });
// @ts-expect-error No caller-selectable return type bypasses the contract.
await ns.catalog.getCatalogProduct<string>({ path: { handle: 'sample' } });
// @ts-expect-error Product response is not a primitive string.
const wrongResponse: string = product.body;
// @ts-expect-error Admin operations use a different authentication surface.
await ns.apps.adminInstallApp();
// @ts-expect-error OAuth is not a bearer app API operation.
await ns.apps.issueAppToken();
// @ts-expect-error Report path enum is checked.
await ns.commerce.getReport({ path: { reportId: 'unknown-report' } });
// @ts-expect-error Purchased labels require their conditional evidence fields.
const incompleteLabel: ContractSchemas['LabelOutcomeEvidence'] = { kind: 'label-outcome', assignmentId: 'assignment-sample', purchaseId: 'purchase-sample', outcome: 'purchased' };
void wrongResponse; void incompleteLabel;

// Projection never promises unselected fields; no-fields calls above stay required.
const selected = await ns.catalog.getCatalogProduct({ path: { handle: 'sample' }, query: { fields: 'title' } });
const selectedHandle: string | undefined = selected.body.handle;
// @ts-expect-error Selection does not guarantee a handle.
const guaranteedHandle: string = selected.body.handle;
await ns.commerce.listOrders({ query: { fields: 'id,lineItems.sku' } });
await ns.commerce.listFulfillmentAssignments({ query: { fields: 'assignmentId,additional_data' } });
// @ts-expect-error fields is one query string, never an array.
await ns.catalog.listCatalogProducts({ query: { fields: ['title'] } });
// @ts-expect-error Dedicated PII reads do not accept projection.
await ns.commerce.readFulfillmentRecipient({ path: { orderId: 'order-sample' }, query: { fields: 'name' } });
const additional: import('../src/index.js').AdditionalData = { 'com.example.connector': { warehouse: 'north', priority: true, count: 3 } };
// @ts-expect-error Flat scalar data cannot contain nested objects.
const nestedAdditional: import('../src/index.js').AdditionalData = { 'com.example.connector': { nested: { enabled: true } } };
void selectedHandle; void guaranteedHandle; void additional; void nestedAdditional;

// Hosted Worker runtime surface type checks
import {
  createHostedWorker,
  createInstallDurableObject,
  doNameForInstall,
  lookupOwn,
  safeFetch,
  scrubForLog,
  writeUsageDataPoint,
} from '../src/index.js';
const hostedWorker = createHostedWorker({ service: 'storefront-app-example', appId: 'com.example.app', version: '1.0.0' });
const HostedDO = createInstallDurableObject({
  provider: 'example',
  async testConnection() { return { ok: true, providerCalls: 1, providerSummary: { ok: true } }; },
});
const doKey: string = doNameForInstall({ storefrontOrigin: 'https://store.example.com', tenantId: 't1', env: 'test', installId: 'i1' });
// @ts-expect-error env must be strictly 'test' | 'production'
doNameForInstall({ storefrontOrigin: 'https://store.example.com', tenantId: 't1', env: 'staging', installId: 'i1' });
const ownVal: number | undefined = lookupOwn({ a: 1 }, 'a');
const wroteUsage: boolean = writeUsageDataPoint({}, { tenantId: 't1', routeOrEvent: 'POST /webhooks', outcome: 'ok', durationMs: 5 });
void hostedWorker; void HostedDO; void doKey; void ownVal; void wroteUsage; void safeFetch; void scrubForLog;

// Hosted-CD edge-safe and Node-only surface type checks
import {
  ALLOWED_BUNDLE_EXTENSIONS,
  FORBIDDEN_INFRA_KEYS,
  canonicalizeJson,
  computeCanonicalDigest,
  computeHostedReleaseDigestsFromEntries,
  evaluateLocalCdReleaseDiff,
  findDestructiveDoMigrations,
  validateArtifactFilePath,
  validateInfraDescriptor,
  validateRelativeArtifactPath,
  type LocalCdReleaseDiffVerdict,
  type ValidatedHostedInfraDescriptor,
} from '../src/index.js';
import { computeHostedReleaseDigests } from '../src/hosted-cd/node.js';

const canonicalStr: string = canonicalizeJson({ b: 1, a: 2 });
const digestStr: Promise<string> = computeCanonicalDigest({ a: 1 });
const relPath: string = validateRelativeArtifactPath('worker/index.mjs');
const artifactCheck: { kind: 'metadata' | 'bundle'; relPath: string } = validateArtifactFilePath('worker/index.mjs');
const entryDigests = await computeHostedReleaseDigestsFromEntries([
  { path: 'tot-app.json', bytes: '{"scopes":["catalog:read"]}' },
  { path: 'infra-descriptor.json', bytes: '{"main":"worker/index.mjs"}' },
  { path: 'worker/index.mjs', bytes: new Uint8Array([1, 2, 3]) },
]);
const diskDigests = await computeHostedReleaseDigests('./artifact');
const validatedInfra: ValidatedHostedInfraDescriptor = validateInfraDescriptor(
  {
    main: 'worker/index.mjs',
    workers_dev: true,
    durable_objects: { bindings: [{ name: 'INSTALL_DO', class_name: 'ExampleDO' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['ExampleDO'] }],
  },
  { durableObjects: [{ name: 'INSTALL_DO', class_name: 'ExampleDO' }] },
);
const destructiveTags: string[] = findDestructiveDoMigrations(validatedInfra);
const cdVerdict: LocalCdReleaseDiffVerdict = evaluateLocalCdReleaseDiff(entryDigests, diskDigests, {
  infraDescriptor: validatedInfra,
});
const cdScope: 'local-digest-only' = cdVerdict.scope;
const extList: readonly string[] = ALLOWED_BUNDLE_EXTENSIONS;
const forbiddenList: readonly string[] = FORBIDDEN_INFRA_KEYS;

// @ts-expect-error workers_dev only permits literal true in HostedInfraDescriptor.
const invalidWorkersDev: import('../src/index.js').HostedInfraDescriptor = { main: 'worker/index.mjs', workers_dev: false };
// @ts-expect-error Artifact entries require bytes to be Uint8Array or string.
await computeHostedReleaseDigestsFromEntries([{ path: 'worker/index.mjs', bytes: 42 }]);
// @ts-expect-error evaluateLocalCdReleaseDiff requires manifestDigest, scopesDigest, and infraDigest.
evaluateLocalCdReleaseDiff({ manifestDigest: 'sha256:0' }, diskDigests);
// @ts-expect-error computeHostedReleaseDigests requires a string artifactDir path.
await computeHostedReleaseDigests(123);
// @ts-expect-error LocalCdReleaseDiffVerdict scope is strictly 'local-digest-only'.
const wrongScope: 'server-authoritative' = cdVerdict.scope;
void canonicalStr; void digestStr; void relPath; void artifactCheck; void destructiveTags;
void cdScope; void extList; void forbiddenList; void invalidWorkersDev; void wrongScope;

import {
  CONTRACT_ORDER_FIXTURES,
  contractOrder,
  contractOrderLineItem,
  createFakeStorefront,
  fulfillmentAssignment,
} from '../src/order-fixtures.js';

const canonicalLine = contractOrderLineItem({ sku: 'SKU-A', quantity: 2, unitPrice: 15 });
// @ts-expect-error — ContractOrder line items never carry lineId
const badLine = contractOrderLineItem({ sku: 'SKU-A', quantity: 1, lineId: 'l1' });
const canonicalOrder = contractOrder({ total: 49, shippingLabel: 'Standard Ground' });
const discOrder = CONTRACT_ORDER_FIXTURES.discounted();
const asgFixture = fulfillmentAssignment({ orderId: canonicalOrder.id });
const fakeSf = createFakeStorefront({ assignments: [asgFixture] });
const versionedApi = new ApiClient({
  origin: 'https://store.example.com',
  auth: { async getAccessToken() { return 'token'; } },
  apiVersion: '2026-12-01',
  onDeprecation(info) {
    const _v: string | undefined = info.apiVersion;
    const _s: string | undefined = info.sunset;
    const _p: string = info.path;
    void _v; void _s; void _p;
  },
});
const pinnedApiVersion: string | undefined = versionedApi.apiVersion;
void canonicalLine; void badLine; void canonicalOrder; void discOrder; void asgFixture; void fakeSf; void pinnedApiVersion;

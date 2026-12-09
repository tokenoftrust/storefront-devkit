# Private Apps — public contract

This directory is the canonical, public, language-neutral contract for Storefront private apps.
Use it to build an independently hosted service that connects to merchant tenants through scoped
APIs and signed webhooks. While each installation record and credential is scoped to one merchant
tenant and stage (`preview`/`env="test"` vs `publication`/`env="production"`), **a single deployed
app service and `tot-app.json` manifest can serve one merchant or many merchants (multi-tenant)**
using the `tenantid` and `appinstallid` carried on every webhook and OAuth token. It contains
documentation, machine-readable specifications, starter examples under [`examples/`](./examples/),
runnable connector recipes under [`recipes/`](./recipes/), self-contained reference samples under
[`samples/`](./samples/), and extensible cloud/runtime hosting guides under
[`hosting/`](./hosting/)—no platform runtime, credentials, tenant data or operator procedures.

Private apps are available today. They are not public marketplace apps: do not infer a public
marketplace or an unapproved self-install flow on live stores from these files. Developers can
self-serve installation and end-to-end verification in the `preview` (`env="test"`) sandbox, and
stage production candidate manifests (`pending_approval`) for 1-click Merchant Owner approval.

## Read in this order

1. This file for scope and boundaries.
2. [`contract/tot-app.schema.json`](./contract/tot-app.schema.json) to author `tot-app.json`.
3. [`contract/scopes.json`](./contract/scopes.json) and
   [`contract/forbidden-scopes.json`](./contract/forbidden-scopes.json) to request the smallest
   permitted access set and understand the compliance floor.
4. [`contract/openapi.yaml`](./contract/openapi.yaml) for the pull API and
   [`contract/asyncapi.yaml`](./contract/asyncapi.yaml) for outbound webhook topics.
5. [`webhooks-and-api.md`](./webhooks-and-api.md) for the concise implementation guide and the
   safe examples in [`contract/examples/`](./contract/examples/).
6. [`hosting/`](./hosting/README.md) (and [`hosting/index.json`](./hosting/index.json)) for
   multi-tenant routing and runtime deployment fast-paths (**Cloudflare Workers**, **AWS Lambda**,
   **Google Cloud Run / Functions**, **Microsoft Azure Functions / Container Apps**, **Docker
   containers**, **pull-only scheduled jobs**, and **local preview tunnels**).

For LLMs and developers, these GitHub-relative files are authoritative. The ToT MCP recipe
`recipe://storefront-private-apps-devbook` is a discovery index to this material; it never
overrides this repository.

## Contract files

| File | Purpose |
|---|---|
| [`contract/tot-app.schema.json`](./contract/tot-app.schema.json) | JSON Schema draft 2020-12 for the app manifest. |
| [`contract/scopes.json`](./contract/scopes.json) | The V1 scope catalog and data-minimization rules. |
| [`contract/forbidden-scopes.json`](./contract/forbidden-scopes.json) | Machine-readable denylist for the non-negotiable compliance floor. |
| [`contract/openapi.yaml`](./contract/openapi.yaml) | OpenAPI 3.1 definition for `/api/apps/v1`. |
| [`error-codes.md`](./error-codes.md), [`contract/error-codes.json`](./contract/error-codes.json) | Error-code catalog: every stable 400/401/403/409/429 code and webhook refusal, with exact cause and remediation (human and machine form). |
| [`contract/asyncapi.yaml`](./contract/asyncapi.yaml) | AsyncAPI 2.6 definition for signed CloudEvents webhooks. |
| [`contract/examples/affiliate.tot-app.json`](./contract/examples/affiliate.tot-app.json) | Safe sample manifest using example-owned identifiers and URLs. |
| [`contract/examples/order.created.cloudevent.json`](./contract/examples/order.created.cloudevent.json) | Safe synthetic `order.created` CloudEvent fixture. |
| [`contract/examples/fulfillment.assignment.created.cloudevent.json`](./contract/examples/fulfillment.assignment.created.cloudevent.json) | Synthetic release notification: `fulfillment.assignment.created`. |
| [`contract/examples/fulfillment.assignments.response.json`](./contract/examples/fulfillment.assignments.response.json) | Synthetic reconciliation response for `GET /fulfillment/assignments`. |
| [`contract/examples/fulfillment.recipient.response.json`](./contract/examples/fulfillment.recipient.response.json) | Synthetic placeholder recipient for `GET /fulfillment/orders/{orderId}/recipient`. |
| [`contract/examples/fulfillment.shipment-evidence.label-outcome.request.json`](./contract/examples/fulfillment.shipment-evidence.label-outcome.request.json), [`...handoff.request.json`](./contract/examples/fulfillment.shipment-evidence.handoff.request.json), [`...response.json`](./contract/examples/fulfillment.shipment-evidence.response.json) | Synthetic shipment-evidence requests and the minimized response. |
| [`contract/examples/fulfillment.refusal.response.json`](./contract/examples/fulfillment.refusal.response.json) | Synthetic refusal body carrying a stable `code`. |
| [`contract/examples/inventory.list.response.json`](./contract/examples/inventory.list.response.json) | Synthetic `GET /inventory` response with a per-location `mirror` ledger reading and `nextCursor`. |
| [`contract/examples/inventory.movement.request.json`](./contract/examples/inventory.movement.request.json), [`...response.json`](./contract/examples/inventory.movement.response.json), [`inventory.refusal.response.json`](./contract/examples/inventory.refusal.response.json) | Synthetic `POST /inventory/movements` request, `InventoryReceipt` response, and `InventoryRefusal` body. |
| [`contract/examples/inventory.changed.cloudevent.json`](./contract/examples/inventory.changed.cloudevent.json) | Synthetic `inventory.changed` CloudEvent fixture. |

## Reference examples, recipes, and samples

Each directory under [`examples/`](./examples/), [`recipes/`](./recipes/), and
[`samples/`](./samples/) is one self-contained, runnable reference app with its own `README.md`,
`meta.json`, `tot-app.json`, and `node:test` verification suite. Every reference implementation is
built only on the published contract in this directory, uses no dependencies beyond Node's standard
library, is configured by environment variables, and carries synthetic placeholder data only. It is
code to read and copy, not a published library, not a ToT-hosted service, and never authoritative
over the contract.

| Asset | Archetype | Scopes | What it shows |
|---|---|---|---|
| [`examples/connector-starter/`](./examples/connector-starter/) | Multi-archetype starter | varies per archetype | Runnable starter for `inventory-sync`, `label-station`, and `dropship` with vendored `connector-kit`, `doctor`, `order`, `stage-candidate`, and offline conformance parity. |
| [`examples/inventory-fulfillment-e2e/`](./examples/inventory-fulfillment-e2e/) | End-to-end API test | `catalog:read`, `inventory:read`, `inventory:write`, `orders:read-minimal`, `reports:read` | Location registration (`GET/PUT /inventory/locations/{locationId}`), stock reads (`GET /inventory`), idempotent movement writes (`POST /inventory/movements`), and self-serve preview order verification (`POST /api/apps/admin/test-orders`). |
| [`examples/python-webhook-verifier/`](./examples/python-webhook-verifier/) | Python 3.11+ reference (stdlib only, not published) | none (offline) | RFC 9421 + RFC 9530 `Content-Digest` webhook verification with replay guard and tenant checks, and `private_key_jwt` client assertions for `POST /api/apps/oauth/token`; unit-tested against Node-signed fixtures. |
| [`recipes/inventory-sync-wms/`](./recipes/inventory-sync-wms/) | Multi-Location WMS Connector | `catalog:read`, `inventory:read`, `inventory:write`, `reports:read` (optional `with-orders`: `+orders:webhook`) | Default inventory-only vs `with-orders` manifests, `LOCATION_FULFILLABLE_CONFIRM_TENANT` fail-closed guard, `QUARANTINE_LOCATION_ID` / quarantine bin isolation, idempotent `PUT /inventory/levels` reconciliation, batch WMS `POST /inventory/movements`, EOM reports, and `inventory.changed` threshold transitions. |
| [`recipes/fulfillment-label-station/`](./recipes/fulfillment-label-station/) | Shipping & Label Station Connector | `orders:read-minimal`, `orders:read-recipient`, `orders:webhook`, `fulfillment:process`, `catalog:read` (dual-app OMS: `oms/tot-app.json` without `fulfillment:process`) | Dual-app OMS coexistence (`SHIPSTATION_OMS_ONLY=1` + `SHIPSTATION_OMS_SOURCE=orders` next to a dedicated label station), `displayOrderNumber`, line `weightGrams`, `fulfillment.label.voided`, `order.cancelled`, truthful PACT `adultSignature` attestation, live `GET /fulfillment/carriers` + `CARRIER_TRACKING_HOSTS` allowlist, 1:N split cartons, and whole-order shipment evidence. |
| [`recipes/dropship-multi-supplier/`](./recipes/dropship-multi-supplier/) | 3PL & Multi-Supplier Routing Connector | `orders:read-minimal`, `orders:read-recipient`, `orders:webhook`, `fulfillment:process`, `inventory:read`, `inventory:write` (Day-1 `inventory-only`: `inventory:read`, `inventory:write`, `catalog:read`) | Day-1 inventory-only mode (`DUOPLANE_INVENTORY_ONLY=1`, `DUOPLANE_MIN_STOCK_THRESHOLD` `<N -> 0` clamping, `DUOPLANE_STOCK_FULFILLABLE`, single-location vs per-vendor prefix), Stone 1 location-keyed processor coexistence `(tenant_id, stage, location_id)`, partial line shipments (`order.partially_fulfilled` → `order.fulfilled`), line exceptions, and Stone 2 multi-supplier cart auto-split. |
| [`recipes/marketing-esp-sync/`](./recipes/marketing-esp-sync/) | Marketing ESP Consent & Recovery Sync | `orders:read-minimal`, `orders:webhook`, `catalog:read`, `customers:read-minimal`, `customers:read-marketing-contact`, `customers:write-marketing-consent` | Email-only ESP contract (`order.paid` → `order_completed`, signed `resumeUrl` validation against `TOT_STOREFRONT_ORIGIN`, keyed HMAC-SHA256 blind-index opt-out webhook via `BREVO_BLIND_INDEX_KEY`, `BREVO_SHIPPING_EMAIL=0` default) plus gated SMS recovery and consent suppression. |
| [`recipes/accounting-erp-sync/`](./recipes/accounting-erp-sync/) | Accounting & ERP Invoice Sync Connector | `orders:read-minimal`, `orders:webhook`, `orders:write-accounting-ref` | Verified `order.invoiced` and `invoice.settled` CloudEvent ingestion, `Order.invoice` hydration (`GET /orders/{id}`), ERP adapters (`QBO`, `XERO`, `NS`), and idempotent `externalAccountingRef` writeback (`POST /orders/{id}/accounting-ref`). |
| [`recipes/accounting-gl-close/`](./recipes/accounting-gl-close/) | Accounting GL Close Connector | `accounting:read-ledger`, `accounting:write-ref`, `reports:read` | Financial subledger & processor settlement close (`GET /accounting/entries`, `GET /accounting/settlements`, insert-once `external-ref` writeback, and `settlement.recorded` webhooks). |
| [`recipes/affiliate-s2s-postback/`](./recipes/affiliate-s2s-postback/) | Affiliate S2S Postback Connector | `orders:webhook`, `attribution:read`, `attribution:write` | Order attribution context reads (`GET /orders/{id}/attribution-context`), commissionable subtotal postbacks, and idempotent attribution writes. |
| [`recipes/bi-warehouse-export/`](./recipes/bi-warehouse-export/) | BI Warehouse Export Connector | `exports:create`, `exports:read`, `accounting:read-ledger` | Ephemeral dataset export jobs (`POST /exports`), `export.completed` webhook ingestion, SHA-256 digest verification, and resumable warehouse loading. |
| [`recipes/pos-inventory-sync/`](./recipes/pos-inventory-sync/) | POS Inventory Sync Connector | `catalog:read`, `inventory:read`, `inventory:write` | Multi-store POS stock synchronization (Lightspeed, KORONA, Clover) into per-location mirror ledgers. |
| [`recipes/odoo-erp-bridge/`](./recipes/odoo-erp-bridge/) | Odoo ERP Coexistence Bridge | `orders:read-minimal`, `orders:webhook`, `inventory:read`, `inventory:write` | Coexistence bridge synchronizing orders and warehouse stock with Odoo 18/19. |
| [`samples/fulfillment-connector/`](./samples/fulfillment-connector/) | Full HTTP/Worker fulfillment sample | `fulfillment:process`, `orders:read-recipient` | End-to-end webhook verification (Content-Digest, RFC 9421), CloudEvents dedupe, reconciliation, recipient read, simulated label provider, and both `node:http` and Cloudflare Worker entrypoints. |

### Pre-cutover Connector Utilities

| Tool | Purpose |
|---|---|
| [`tools/sku-diff.mjs`](../../tools/sku-diff.mjs) | Standalone, zero-secret unmatched-SKU diff CLI comparing a vendor/WMS/dropship SKU export (JSON or CSV) against a Storefront inventory catalog (captured `GET /api/apps/v1/inventory` JSON or live cursor-paginated read), with trim/case-insensitive normalization and `--json` output. |

## Safety boundary

An app may read only granted, minimized data; receive its subscribed events; and write only to the
narrowly scoped app surfaces its install grants (`attribution:write` in its own namespace,
`inventory:write` for mirror-ledger stock corrections, location upserts, and idempotent level
reconciliation, and `fulfillment:process` for assigned whole-order shipment evidence, split-carton
shipments, and assignment exceptions). It may not change or bypass age/identity checks, tax,
jurisdiction, required warnings, content-security policy, go-live, signed carts, or checkout
totals. The denylist is normative: if a requested capability is not in the scope catalog—or is
listed as forbidden—do not try to recreate it through a widget, webhook response, or undocumented
endpoint.

Use the language and framework appropriate to your service. The devkit intentionally publishes no
npm library or platform runtime; the reference examples, recipes, and samples are copyable source,
not packages. Keep installation credentials server-side and use the CLI fixtures (`tot app dev`,
`tot app conformance --url <loopbackWebhookUrl> --archetype <label-station|dropship|inventory-sync> --certify --app-id <id> [--receipt <path>]`),
the 1-click **"Run Smoke Test"** on `/dashboard/<tenant>/apps` (`POST /api/apps/admin/test-orders` with `action: "smoke"`),
or the synthetic examples here for local and preview tests.

## Versioning

This is contract major version 1 (currently **1.8.1**, tracked in [`contract/sync.json`](./contract/sync.json)
and vendored with `storefront-connector-kit` **1.3.0**). The V1 catalog in [`contract/scopes.json`](./contract/scopes.json)
declares 24 least-privilege scopes across catalog, orders, holds, accounting subledger/GL references,
inventory/locations/stocktakes, purchasing/POs, proposals, reports, attribution, widgets, fulfillment
processing, consent-gated recipient and marketing-contact reads, marketing opt-outs, and ephemeral
exports (backed by 10 closed export row schemas in [`contract/export-schemas/`](./contract/export-schemas/)).

Key v1.8.1 surfaces include multi-location inventory (`GET /api/apps/v1/inventory`,
`GET /api/apps/v1/inventory/locations`, and `PUT /api/apps/v1/inventory/locations/{locationId}`),
idempotent absolute on-hand level reconciliation (`PUT /api/apps/v1/inventory/levels` with
`sku`, `onHand`, `observedAt`, and `Idempotency-Key`), atomic batch movement writes, carrier capability discovery (`GET /fulfillment/carriers` with PACT/adult-signature
metadata and closed `CARRIER_TRACKING_HOSTS`), location-keyed fulfillment assignments with 1:N split
shipments and exception reporting, `fulfillment.label.voided` and `order.cancelled` webhooks,
`private_key_jwt` authentication, consent-gated marketing contact/opt-out endpoints, ephemeral BI
exports, `?fields=` projection support, and self-serve preview testing (`POST /api/apps/admin/test-orders`)
plus production candidate staging (`POST /api/apps/admin/candidates`).

`contractVersion: "1"` in a manifest and `dataschemaversion: "1"` in a CloudEvent pin that line.
Additive compatible changes are minor; removing or narrowing a field or changing a scope meaning
requires a new major line. Do not fork scope strings, event names, widget placements, or the
forbidden-scope list.

## Stable links

[`../../private-apps/`](../../private-apps/) remains the historical/stable public guide and points
here for contract material. [`../`](../) remains the Apps front door.

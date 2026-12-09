# Recipe: 3PL & Multi-Supplier Dropship Routing (`dropship-multi-supplier`)

**Target systems:** Multi-warehouse 3PL routers, dropship supplier portals (e.g., Duoplane), and split-fulfillment connectors.

**Contract pin:** `private-apps@1.8.1` (`connector-kit` `1.3.0`; see [`PIN.json`](./PIN.json)).

**Manifests & Scopes:**
- **Day-1 inventory-only manifest ([`inventory-only/tot-app.json`](./inventory-only/tot-app.json)):** `inventory:read`, `inventory:write`, `catalog:read` — no order access and no webhooks (`DUOPLANE_INVENTORY_ONLY=1`).
- **Full dropship (`with-orders`) manifest ([`tot-app.json`](./tot-app.json)):** `orders:read-minimal`, `orders:read-recipient`, `orders:webhook`, `fulfillment:process`, `inventory:read`, `inventory:write` — full PO routing, partial shipments, holds, cancellations, and line exceptions.

This recipe demonstrates how a multi-supplier dropship or 3PL connector integrates with Storefront
Private Apps v1.8.1 across **Day-1 Inventory-Only Sync**, **Stone 1 (Live)** — location-keyed
processor coexistence, partial PO line shipments, and line-level exceptions — and **Stone 2
(Contract Locked)** — multi-supplier single-cart auto-split across distinct `(appInstallId, locationId)`
processor pairs.

---

## Day-1 Inventory-Only Mode (`DUOPLANE_INVENTORY_ONLY=1`)

Merchants adopting dropship inventory sync before routing live purchase orders install the minimal
inventory-only manifest (`inventory:read`, `inventory:write`, `catalog:read`, zero order access,
zero webhooks) and run with `DUOPLANE_INVENTORY_ONLY=1`:

| Setting | Default | Behavior |
|---|---|---|
| `DUOPLANE_INVENTORY_ONLY` | `0` | `1` runs supplier stock sync only (startup + `VENDOR_STOCK_SECONDS` interval) and skips fulfillment assignment intake, PO creation, and tracking polls. |
| `DUOPLANE_MIN_STOCK_THRESHOLD` | `0` | Non-negative integer; vendor `quantity_available` strictly `< N` (and negative finite values) clamps to `0`. Invalid negative/non-integer thresholds and boolean/non-numeric/out-of-range quantities fail closed (`parseMinStockThreshold`, `parseVendorQuantity`). |
| `DUOPLANE_STOCK_FULFILLABLE` | `0` | `1` registers synced locations with `isFulfillable: true` and `kind: "warehouse"` (Storefront fulfillable location kind); `0` registers non-fulfillable `dropship_vendor` locations (`buildVendorLocationWrite`). |
| `DUOPLANE_STOCK_LOCATION_ID` | *(unset)* | **Single-location mode:** sums supplier counts per SKU across all vendors first, then applies `DUOPLANE_MIN_STOCK_THRESHOLD` to the total and attaches `observedAt` (ISO-8601 UTC). Only previously-managed SKUs (`managedSkus`) absent from all vendor feeds are written as `0`; unmanaged store catalog SKUs are never zeroed. Replaces `VENDOR_LOCATION_PREFIX`. |
| `VENDOR_LOCATION_PREFIX` | *(required unless single-location is set)* | **Per-vendor mode:** declares `<prefix><vendorId>` per supplier and applies `DUOPLANE_MIN_STOCK_THRESHOLD` per supplier independently (`aggregateVendorStock`). |

### Pre-cutover SKU Reconciliation (`tools/sku-diff.mjs`)

Before enabling continuous supplier stock sync on a store, compare the vendor/supplier SKU export
(JSON or CSV) against the Storefront inventory catalog (`GET /api/apps/v1/inventory`) using the
generic unmatched-SKU diff tool in [`../../../../tools/sku-diff.mjs`](../../../../tools/sku-diff.mjs):

```bash
# Offline diff against a captured GET /api/apps/v1/inventory JSON snapshot:
node tools/sku-diff.mjs --vendor supplier-catalog.csv --vendor-field vendor_sku --storefront storefront-inventory.json --json

# Live cursor-paginated diff (bearer token is never logged):
TOT_ACCESS_TOKEN="$TOT_APP_TOKEN" node tools/sku-diff.mjs \
  --vendor supplier-catalog.json \
  --storefront-url https://storefront.tokenoftrust.store \
  --tenant "$TENANT" \
  --case-insensitive
```

---

## Stone 1 (Live) vs. Stone 2 (Contract Locked)

### Stone 1 — Location-Keyed Processor Coexistence (Live Today)

1. **Per-location processor binding (`(tenant_id, stage, location_id)`):**
   Multiple fulfillment processors can coexist on a single tenant and stage, each bound to its own
   `locationId` (with `*` / `unspecified` serving as the catch-all processor). For example, an
   in-house label station install can handle `wh-house-tx` while a 3PL/dropship router install handles
   `vendor-west-ca`.
2. **Assignment lines & location routing (`GET /api/apps/v1/fulfillment/assignments`):**
   Each `FulfillmentAssignment` carries `locationId`, `allowedCarriers`, `adultSignatureRequired`,
   and `lines[]` (`lineId`, `sku`, `locationId`, `quantity`, `shipped` / `fulfilledQuantity`,
   `cancelled` / `cancelledQuantity`, `remaining`).
3. **Partial line shipments (`POST /api/apps/v1/fulfillment/assignments/{assignmentId}/shipments`):**
   When a vendor ships a subset of the assigned lines (or partial quantities of a line), the
   platform records the shipment against the line's `remaining` quantity and emits
   `order.partially_fulfilled` (`complete: false`). When the final open unit ships in a subsequent
   carton, the platform transitions the order to fulfilled and emits `order.fulfilled` once
   (`complete: true`).
4. **Processor line exceptions (`POST /api/apps/v1/fulfillment/assignments/{assignmentId}/exceptions`):**
   When a dropship vendor or 3PL cannot ship a line, it reports an exception (`backordered`,
   `cannot_fulfill` / `vendor_rejected`, `out_of_stock`, `damaged`, `address_undeliverable`,
   `carrier_refused`) with `lines[]` and an optional operational `note` (never customer PII). The
   exception surfaces on the Storefront operator desk for resolution without silently mutating
   payment or tax.

### Stone 2 — Multi-Supplier Single-Cart Auto-Split (Contract Locked)

When a single customer cart contains items sourced from multiple distinct `(appInstallId, locationId)`
pairs (for example, one in-house warehouse SKU fulfilled by an internal label station and one dropship SKU
fulfilled by an external supplier router), the Stone 2 routing model partitions the order at release time into
independent, versioned line assignments per `(appInstallId, locationId)` pair:

- Each processor sees and acts only on its own assigned lines (`GET /fulfillment/assignments`).
- Partial shipments from any vendor emit `order.partially_fulfilled`; `order.fulfilled` fires once
  every assignment on the order has shipped its remaining open quantity.
- Contact privacy holds identically: no customer PII appears in `fulfillment.assignment.*` webhooks
  or PO assignment lists; each processor hydrates the ship-to address through the audited,
  consent-gated `GET /fulfillment/orders/{orderId}/recipient` endpoint.

---

## Self-Serve Multi-Warehouse Preview Loop (`env="test"`)

Set `TENANT` to the test store and `LOCATION_ID` to its preview fulfillment location.

```bash
# 1. Inside a cloned store checkout, seed the preview catalog with multi-warehouse locations and stock:
tot catalog seed --preset=multi-warehouse
tot preview

# 2. Validate and install the multi-supplier routing connector in test mode:
tot app dev validate ./tot-app.json
tot app install --tenant "$TENANT" --env=test --app .

# 3. Bind the test install to one supplier location, then create and release a synthetic order for it.
# Set INSTALL_ID to the install ID printed by install.
tot app test-order bind "$INSTALL_ID" --tenant "$TENANT" --url https://storefront.tokenoftrust.store --location "$LOCATION_ID"
tot app test-order create --tenant "$TENANT" --url https://storefront.tokenoftrust.store --location "$LOCATION_ID"

# Set ORDER_ID to the order ID printed by create.
tot app test-order release "$ORDER_ID" --tenant "$TENANT" --url https://storefront.tokenoftrust.store
```

---

## Run Offline Verification

```bash
node index.mjs --self-test
npm test
```

## Vendored connector-kit

`vendor/connector-kit/` is a byte-identical copy of [`packages/connector-kit/src`](../../../../packages/connector-kit/).
`index.mjs` makes every call through `ApiClient`.
Do not edit it. Refresh every copy with `node packages/connector-kit/scripts/vendor.mjs`; CI runs
`node packages/connector-kit/scripts/vendor.mjs --check` and refuses a copy that differs.

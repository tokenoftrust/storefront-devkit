# Recipe: Shipping & Label Station Connector (`fulfillment-label-station`)

**Target systems:** Shipping & label stations (e.g., Veeqo, ShipStation), multi-carrier rate/label desks, one-way OMS coexistence connectors, and regional/PACT Act fulfillment workflows.

**Contract pin:** `private-apps@1.8.1` (`connector-kit` `1.3.0`; see [`PIN.json`](./PIN.json)).

**Manifests & Scopes:**
- **Bound label station ([`tot-app.json`](./tot-app.json)):** `orders:read-minimal`, `orders:read-recipient`, `orders:webhook`, `fulfillment:process`, `catalog:read`; webhooks `fulfillment.assignment.created`, `fulfillment.assignment.updated`, `fulfillment.label.voided`, `order.partially_fulfilled`, `order.fulfilled`, `order.cancelled`.
- **Dual-app OMS coexistence ([`oms/tot-app.json`](./oms/tot-app.json)):** `orders:read-minimal`, `orders:read-recipient`, `orders:webhook` — **no `fulfillment:process`**; webhooks `order.paid`, `order.cancelled`, `order.fulfilled`.

This recipe demonstrates how an external shipping/label station connects to Storefront Private Apps
v1.8.1 to receive order release assignments, hydrate the consent-gated ship-to recipient, validate
carrier eligibility against `GET /fulfillment/carriers` and the closed `CARRIER_TRACKING_HOSTS`
allowlist (including PACT Act & truthful `adultSignature` attestation across national and regional
carriers), resolve `displayOrderNumber` and line `weightGrams`, handle `fulfillment.label.voided`
and `order.cancelled`, and report either **1:N split-carton shipments**
(`POST /fulfillment/assignments/{assignmentId}/shipments`) or **whole-order shipment evidence**
(`POST /fulfillment/orders/{orderId}/shipment-evidence` with `label-outcome`, `label-voided`, and `handoff`).

> **Companion sample:** For a complete HTTP server + Cloudflare Worker implementation of RFC 9421
> webhook signature verification and preview-cookie transport, see
> [`../../samples/fulfillment-connector/`](../../samples/fulfillment-connector/).

---

## Dual-App Coexistence (Label Station + Order-Driven OMS)

When one app is the bound fulfillment processor (for example, a Veeqo label station buying UPS /
FedEx / OnTrac labels) and a second app (for example, ShipStation in OMS mode) mirrors orders for
packing slips and order review without buying labels, install two manifests side-by-side:

| Role | Manifest | Env / Mode | Scopes | Topics |
|---|---|---|---|---|
| **Bound Label Station** | [`tot-app.json`](./tot-app.json) | Default label-station mode | `orders:read-minimal`, `orders:read-recipient`, `orders:webhook`, `fulfillment:process`, `catalog:read` | `fulfillment.assignment.created`, `fulfillment.assignment.updated`, `fulfillment.label.voided`, `order.partially_fulfilled`, `order.fulfilled`, `order.cancelled` |
| **Order-Driven OMS** | [`oms/tot-app.json`](./oms/tot-app.json) | `SHIPSTATION_OMS_ONLY=1` + `SHIPSTATION_OMS_SOURCE=orders` | `orders:read-minimal`, `orders:read-recipient`, `orders:webhook` (no `fulfillment:process`) | `order.paid`, `order.cancelled`, `order.fulfilled` |

- The OMS install never binds as processor, reads no fulfillment assignments, mounts no label-provider
  webhook route, skips carrier-scan polling, and marks orders shipped with `notifyCustomer: false`
  (Storefront sends the Shipping Confirmation email).
- Both apps hydrate `GET /fulfillment/orders/{orderId}/recipient` strictly in memory and never persist
  or log recipient PII.

---

## Contract Surfaces Demonstrated

### 1. Assignment release notifications, `displayOrderNumber`, `weightGrams`, and lifecycle webhooks

When an order is released to your processor, the platform emits `fulfillment.assignment.created`
(6-key notification envelope, zero PII). Your connector reconciles via `GET /fulfillment/assignments`
to read `assignmentId`, `orderId`, `displayOrderNumber`, `purchaseId`, `locationId`, `allowedCarriers`,
`adultSignatureRequired`, and `lines[]` (`sku`, `quantity`, `weightGrams`, `shipped`, `cancelled`, `remaining`):

- **Order number (`resolveDisplayOrderNumber`):** Use `orderNumber ?? displayOrderNumber ?? orderId`,
  validated against `^[A-Za-z0-9._-]{1,50}$` before sending to the label station or OMS.
- **Line weight (`resolveLineWeightGrams`):** Prefer explicit operator SKU weight overrides, then
  the line's Storefront `weightGrams` (backed by `catalog:read` where needed), then a configured default.
- **Voids & cancellations:** Subscribe to `fulfillment.label.voided` (carries the **voided**
  label's `purchaseId` so the station records the void and reconciles `GET /fulfillment/assignments`
  for the replacement attempt's next `purchaseId`) and `order.cancelled` (voids un-scanned labels
  and cancels the order in the shipping platform idempotently).

### 2. Live carrier catalog, PACT Act enforcement, and `CARRIER_TRACKING_HOSTS` allowlist (`GET /api/apps/v1/fulfillment/carriers`)

Regulated stores (such as vape/nicotine tenants with PACT Act enabled) restrict which carriers can
transport parcels and require adult signature (`21+`) on delivery:

The response is `{ carriers, allowedCarriers, pactEnabled, adultSignatureRequired }`: `carriers` is
the whole catalog below, and `allowedCarriers` is the codes this store's carrier policy allows. Ship
only with a code in `allowedCarriers` (and in the assignment's own `allowedCarriers`).

| Carrier Code (`CarrierCode`) | Station Slug / Alias | `pactEligible` | `adultSignature` | Allowed Tracking Host (`CARRIER_TRACKING_HOSTS`) |
|---|---|---|---|---|
| `UPS` | `ups` | `true` | `supported` | `www.ups.com` |
| `FEDEX` | `fedex` | `true` | `supported` | `www.fedex.com` |
| `DHL` | `dhl_express` | `true` | `supported` | `www.dhl.com` |
| `ONTRAC` | `ontrac` / `lasership` | `true` | `supported` | `www.ontrac.com` |
| `GLS_US` | `gso_gls` | `true` | `supported` | `www.gls-us.com` |
| `LSO` | `lso` | `true` | `supported` | `www.lso.com` |
| `SPEE_DEE` | `spee_dee` | `true` | `supported` | `www.speedeedelivery.com` |
| `STAT_OVERNIGHT` | `stat_overnight` | `true` | `supported` | `www.statovernight.com` |
| `BETTER_TRUCKS` | `better_trucks` | `true` | `supported` | `www.bettertrucks.com` |
| `USPS` | `usps` | **`false`** | `supported` | `tools.usps.com` |

- **Carrier prohibition:** On a PACT-enabled store `USPS` is absent from `allowedCarriers`, and reporting
  a `USPS` shipment is refused fail-closed with `409 carrier-prohibited`.
- **Truthful PACT adult-signature attestation (`attestAdultSignature`):** Report
  `adultSignature: "accepted"` only when the label provider's persisted shipment record explicitly
  confirms adult signature (`adult_signature` / `true`); otherwise report `"absent"` (or `"refused"`),
  void the non-compliant label before carrier scan, and raise an exception. Any shipment missing
  `adultSignature: "accepted"` when `adultSignatureRequired: true` is refused with `409 adult-signature`.
- **Closed `CARRIER_TRACKING_HOSTS` allowlist (`sanitizeCarrierTrackingUrl`):** Validate every
  `trackingUrl` against the live `/fulfillment/carriers` `trackingHosts` allowlist (`https://`, no
  userinfo); replace any third-party or aggregator tracking link with the carrier's official tracking page.

### 3. Consent-gated recipient hydration (`GET /api/apps/v1/fulfillment/orders/{orderId}/recipient`)

Reads the decrypted ship-to address for one assigned order (`no-store`). Requires live owner consent
for `purpose: "fulfillment-shipping"`. Every admitted read is recorded in the append-only contact
audit log before decryption. Pass the recipient to your label provider in memory only — **never log
or persist recipient PII**.

### 4. Two Shipment Write-Back Paths

1. **1:N Split-Carton Shipments (`POST /api/apps/v1/fulfillment/assignments/{assignmentId}/shipments`):**
   When an assignment packs into multiple boxes or ships across multiple carriers, post each carton
   with its `lines[]` (`sku`, `quantity`), `carrier`, `service`, `trackingNumber`, `trackingUrl`, and
   `adultSignature`. Partial cartons emit `order.partially_fulfilled` (`complete: false`); the carton
   that ships the final remaining unit emits `order.fulfilled` (`complete: true`).
2. **Whole-Order Shipment Evidence (`POST /api/apps/v1/fulfillment/orders/{orderId}/shipment-evidence`):**
   For single-parcel whole-order workflows:
   - `kind: "label-outcome"` (`outcome: "purchased" | "unknown" | "voided"`, alias `label-purchased`) records the label under the assignment's `purchaseId`.
   - `kind: "label-voided"` voids a purchased label before carrier handoff, returning `label: "none"` and minting the **next attempt's `purchaseId`** so a replacement label can be bought cleanly.
   - `kind: "handoff"` (alias `handed-off`) confirms carrier scan acceptance and emits `order.fulfilled`.

---

## Self-Serve Regulated PACT Preview Verification (`env="test"`)

Set `TENANT` to the test store and `LOCATION_ID` to its preview fulfillment location.

```bash
# 1. Inside a cloned store checkout, seed the preview store with the regulated-vape preset (enables PACT Act & adultSignature):
tot catalog seed --preset=regulated-vape
tot preview

# 2. Validate and install the connector in test mode:
tot app dev validate ./tot-app.json
tot app install --tenant "$TENANT" --env=test --app .

# 3. Bind the test install to the fulfillment location, then create and release a synthetic order.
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
`index.mjs` makes every call through `ApiClient` and verifies inbound deliveries with `WebhookReceiver` (`createLabelStationWebhookReceiver`).
Do not edit it. Refresh every copy with `node packages/connector-kit/scripts/vendor.mjs`; CI runs
`node packages/connector-kit/scripts/vendor.mjs --check` and refuses a copy that differs.
